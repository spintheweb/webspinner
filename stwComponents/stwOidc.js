/**
 * @fileoverview OpenID Connect (OIDC) Authorization Code + PKCE client for
 * enterprise SSO authentication.
 *
 * Authenticates users against an external enterprise identity provider
 * (e.g., Microsoft Entra ID, Okta, Google Workspace, Keycloak) and delegates
 * authorization, roles, and RBV enforcement to local Spin the Web accounts in
 * `STWSecurity`.
 *
 * @author Gemini
 * @version 1.0.0
 * @module stwOidc
 * @license AGPL-3.0-or-later
 */
import { constants, createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { envGet, readBooleanSetting } from "./stwConfig.js";
import { getCookies, setCookie } from "./stwNode.js";
import { secureResponse } from "./stwResponse.js";
import { STWSecurity } from "./stwSecurity.js";

const CACHE_TTL_MS = 10 * 60_000;
const OIDC_PENDING_TTL_MS = 5 * 60_000;
const OIDC_FETCH_TIMEOUT_MS = 15_000;
const CLOCK_SKEW_SECONDS = 60;
const MAX_ADMIN_BODY_BYTES = 256 * 1024;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const AUTH_CONFIG_DEFAULTS = {
	AUTH_LOCAL: "true",
	OIDC_ISSUER: "",
	OIDC_CLIENT_ID: "",
	OIDC_REDIRECT_URI: "",
	OIDC_SCOPES: "openid profile email",
	OIDC_LABEL: "Sign in with SSO",
	OIDC_SUBJECT_CLAIM: "sub",
	OIDC_LINK_BY_EMAIL: "true"
};

const discoveryCache = new Map();
const jwksCache = new Map();

const ALG_SPECS = {
	RS256: { digest: "sha256" },
	RS384: { digest: "sha384" },
	RS512: { digest: "sha512" },
	PS256: { digest: "sha256", padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
	PS384: { digest: "sha384", padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 },
	PS512: { digest: "sha512", padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 },
	ES256: { digest: "sha256", dsaEncoding: "ieee-p1363" },
	ES384: { digest: "sha384", dsaEncoding: "ieee-p1363" },
	ES512: { digest: "sha512", dsaEncoding: "ieee-p1363" },
	EdDSA: { digest: null }
};

function isOidcConfigured() {
	return Boolean(envGet("OIDC_ISSUER", "").trim() && envGet("OIDC_CLIENT_ID", "").trim());
}

function getOidcLabel() {
	return envGet("OIDC_LABEL", "").trim() || "Sign in with SSO";
}

function resetOidcCache() {
	discoveryCache.clear();
	jwksCache.clear();
}

function constantTimeEquals(a, b) {
	if (typeof a !== "string" || typeof b !== "string") return false;
	const bufA = Buffer.from(a, "utf8");
	const bufB = Buffer.from(b, "utf8");
	return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function validateProviderUrl(rawUrl, label) {
	let parsed;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new TypeError(`Invalid ${label} URL`);
	}
	if (parsed.protocol === "https:") return parsed;
	if (parsed.protocol === "http:" && !readBooleanSetting("DEPLOYED") && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
		return parsed;
	}
	throw new TypeError(`${label} URL must use HTTPS`);
}

function resolveRedirectUri(requestUrl) {
	const configured = envGet("OIDC_REDIRECT_URI", "").trim();
	if (configured) return configured;
	return `${requestUrl.origin}/stw/auth/oidc/callback`;
}

async function fetchJson(url, options, fetchImpl) {
	const response = await fetchImpl(url, {
		...options,
		signal: options?.signal ?? AbortSignal.timeout(OIDC_FETCH_TIMEOUT_MS)
	});
	if (!response.ok) {
		throw new Error(`OIDC endpoint returned HTTP ${response.status}`);
	}
	return await response.json();
}

async function getDiscovery(issuer, fetchImpl) {
	const normalized = validateProviderUrl(issuer, "OIDC issuer").href.replace(/\/+$/, "");
	const cached = discoveryCache.get(normalized);
	if (cached && Date.now() < cached.expiresAt) return cached.value;
	const doc = await fetchJson(`${normalized}/.well-known/openid-configuration`, { method: "GET" }, fetchImpl);
	if (!doc || typeof doc !== "object" || typeof doc.issuer !== "string" ||
		typeof doc.authorization_endpoint !== "string" ||
		typeof doc.token_endpoint !== "string" ||
		typeof doc.jwks_uri !== "string") {
		throw new Error("Invalid OIDC discovery metadata");
	}
	validateProviderUrl(doc.authorization_endpoint, "OIDC authorization_endpoint");
	validateProviderUrl(doc.token_endpoint, "OIDC token_endpoint");
	validateProviderUrl(doc.jwks_uri, "OIDC jwks_uri");
	discoveryCache.set(normalized, { value: doc, expiresAt: Date.now() + CACHE_TTL_MS });
	return doc;
}

async function getJwks(jwksUri, fetchImpl, forceRefresh = false) {
	if (!forceRefresh) {
		const cached = jwksCache.get(jwksUri);
		if (cached && Date.now() < cached.expiresAt) return cached.keys;
	}
	const doc = await fetchJson(jwksUri, { method: "GET" }, fetchImpl);
	if (!doc || !Array.isArray(doc.keys)) {
		throw new Error("Invalid OIDC JWKS payload");
	}
	jwksCache.set(jwksUri, { keys: doc.keys, expiresAt: Date.now() + CACHE_TTL_MS });
	return doc.keys;
}

function parseJsonBase64Url(segment, label) {
	try {
		return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
	} catch {
		throw new Error(`Malformed ID token ${label}`);
	}
}

function selectMatchingKeys(keys, header) {
	return keys.filter((key) =>
		key && typeof key === "object" &&
		(key.use === void 0 || key.use === "sig") &&
		(!header.kid || key.kid === header.kid) &&
		(!key.alg || key.alg === header.alg)
	);
}

async function verifyIdToken(idToken, { expectedIssuer, clientId, expectedNonce, jwksUri, fetchImpl }) {
	if (typeof idToken !== "string") throw new Error("Missing ID token");
	const parts = idToken.split(".");
	if (parts.length !== 3 || parts.some((part) => !part)) {
		throw new Error("Malformed ID token");
	}
	const [headerB64, payloadB64, signatureB64] = parts;
	const header = parseJsonBase64Url(headerB64, "header");
	const payload = parseJsonBase64Url(payloadB64, "payload");
	const spec = ALG_SPECS[header?.alg];
	if (!spec) {
		throw new Error(`Unsupported ID token algorithm: ${String(header?.alg || "")}`);
	}

	let keys = await getJwks(jwksUri, fetchImpl, false);
	let candidates = selectMatchingKeys(keys, header);
	if (!candidates.length && header.kid) {
		keys = await getJwks(jwksUri, fetchImpl, true);
		candidates = selectMatchingKeys(keys, header);
	}
	if (!candidates.length) {
		throw new Error("No matching JWKS key found for ID token");
	}

	const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
	const signature = Buffer.from(signatureB64, "base64url");
	let verified = false;
	for (const jwk of candidates) {
		try {
			const publicKey = createPublicKey({ key: jwk, format: "jwk" });
			const keyArg = spec.padding
				? { key: publicKey, padding: spec.padding, saltLength: spec.saltLength }
				: spec.dsaEncoding
					? { key: publicKey, dsaEncoding: spec.dsaEncoding }
					: publicKey;
			if (verify(spec.digest, signingInput, keyArg, signature)) {
				verified = true;
				break;
			}
		} catch {
		}
	}
	if (!verified) {
		throw new Error("Invalid ID token signature");
	}

	if (!payload || typeof payload !== "object") throw new Error("Invalid ID token payload");
	if (payload.iss !== expectedIssuer) throw new Error("ID token issuer mismatch");
	const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
	if (!audList.includes(clientId)) throw new Error("ID token audience mismatch");
	if (audList.length > 1 && payload.azp !== clientId) throw new Error("ID token authorized party mismatch");

	const now = Math.floor(Date.now() / 1000);
	if (typeof payload.exp !== "number" || now > payload.exp + CLOCK_SKEW_SECONDS) {
		throw new Error("ID token is expired");
	}
	if (payload.nbf !== void 0 && (typeof payload.nbf !== "number" || now + CLOCK_SKEW_SECONDS < payload.nbf)) {
		throw new Error("ID token is not yet valid");
	}
	if (!constantTimeEquals(payload.nonce, expectedNonce)) {
		throw new Error("ID token nonce mismatch");
	}
	if (typeof payload.sub !== "string" || !payload.sub) {
		throw new Error("ID token missing subject");
	}
	return payload;
}

async function handleOidcRequest(request, session, sessionId, rotateSession, { fetchImpl = fetch } = {}) {
	const url = new URL(request.url);
	if (url.pathname !== "/stw/auth/oidc/login" && url.pathname !== "/stw/auth/oidc/callback") {
		return null;
	}
	if (request.method !== "GET") {
		return secureResponse("Method not allowed", { status: 405, headers: { Allow: "GET" } });
	}
	if (!isOidcConfigured()) {
		return secureResponse("Enterprise SSO is not configured", {
			status: 404,
			headers: { "Cache-Control": "no-store" }
		});
	}

	const issuer = envGet("OIDC_ISSUER", "").trim();
	const clientId = envGet("OIDC_CLIENT_ID", "").trim();
	const redirectUri = resolveRedirectUri(url);

	if (url.pathname === "/stw/auth/oidc/login") {
		try {
			const discovery = await getDiscovery(issuer, fetchImpl);
			let rawReturn = url.searchParams.get("returnTo") || "";
			if (!rawReturn) {
				const referer = request.headers.get("referer");
				if (referer) {
					try {
						const refUrl = new URL(referer);
						if (refUrl.origin === url.origin) rawReturn = `${refUrl.pathname}${refUrl.search}`;
					} catch {
						// Ignore malformed referer header.
					}
				}
			}
			const returnTo = rawReturn.startsWith("/") && !rawReturn.startsWith("//") ? rawReturn : "/";
			const state = randomBytes(24).toString("base64url");
			const nonce = randomBytes(24).toString("base64url");
			const codeVerifier = randomBytes(32).toString("base64url");
			const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
			session.oidcPending = {
				state,
				nonce,
				codeVerifier,
				returnTo,
				expiresAt: Date.now() + OIDC_PENDING_TTL_MS
			};
			const authUrl = new URL(discovery.authorization_endpoint);
			authUrl.searchParams.set("response_type", "code");
			authUrl.searchParams.set("client_id", clientId);
			authUrl.searchParams.set("redirect_uri", redirectUri);
			authUrl.searchParams.set("scope", envGet("OIDC_SCOPES", "").trim() || "openid profile email");
			authUrl.searchParams.set("state", state);
			authUrl.searchParams.set("nonce", nonce);
			authUrl.searchParams.set("code_challenge", codeChallenge);
			authUrl.searchParams.set("code_challenge_method", "S256");

			const headers = new Headers({
				Location: authUrl.href,
				"Cache-Control": "no-store"
			});
			if (sessionId && getCookies(request.headers).sessionId !== sessionId) {
				setCookie(headers, {
					name: "sessionId",
					value: sessionId,
					httpOnly: true,
					secure: url.protocol === "https:",
					sameSite: "Lax"
				});
			}
			return secureResponse(null, { status: 302, headers });
		} catch (error) {
			console.error("OIDC login initiation failed:", error);
			return secureResponse("Unable to initiate enterprise SSO", {
				status: 502,
				headers: { "Cache-Control": "no-store" }
			});
		}
	}

	const pending = session.oidcPending;
	delete session.oidcPending;

	if (url.searchParams.get("error")) {
		return secureResponse("Enterprise sign-in was cancelled or denied", {
			status: 401,
			headers: { "Cache-Control": "no-store" }
		});
	}

	const code = url.searchParams.get("code") || "";
	const state = url.searchParams.get("state") || "";
	if (!pending || Date.now() > pending.expiresAt || !code || !constantTimeEquals(state, pending.state)) {
		return secureResponse("Invalid or expired SSO state", {
			status: 400,
			headers: { "Cache-Control": "no-store" }
		});
	}

	let claims;
	let subject;
	let discovery;
	try {
		discovery = await getDiscovery(issuer, fetchImpl);
		const body = new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: redirectUri,
			client_id: clientId,
			code_verifier: pending.codeVerifier
		});
		const clientSecret = envGet("OIDC_CLIENT_SECRET", "").trim();
		if (clientSecret) body.set("client_secret", clientSecret);

		const tokenDoc = await fetchJson(discovery.token_endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
			body: body.toString()
		}, fetchImpl);
		claims = await verifyIdToken(tokenDoc?.id_token, {
			expectedIssuer: discovery.issuer,
			clientId,
			expectedNonce: pending.nonce,
			jwksUri: discovery.jwks_uri,
			fetchImpl
		});
		const subjectClaim = envGet("OIDC_SUBJECT_CLAIM", "").trim() || "sub";
		if ((typeof claims[subjectClaim] !== "string" || !claims[subjectClaim].trim() || !claims.email) &&
			typeof tokenDoc?.access_token === "string" && tokenDoc.access_token &&
			typeof discovery.userinfo_endpoint === "string" && discovery.userinfo_endpoint) {
			validateProviderUrl(discovery.userinfo_endpoint, "OIDC userinfo_endpoint");
			const userinfo = await fetchJson(discovery.userinfo_endpoint, {
				method: "GET",
				headers: { Authorization: `Bearer ${tokenDoc.access_token}`, Accept: "application/json" }
			}, fetchImpl);
			if (userinfo && typeof userinfo === "object") {
				if (userinfo.sub !== void 0 && userinfo.sub !== claims.sub) {
					throw new Error("OIDC userinfo subject mismatch");
				}
				claims = { ...userinfo, ...claims, iss: claims.iss, sub: claims.sub };
			}
		}
		subject = typeof claims[subjectClaim] === "string" ? claims[subjectClaim].trim() : "";
		if (!subject) {
			throw new Error(`OIDC response missing subject claim: ${subjectClaim}`);
		}
	} catch (error) {
		console.error("OIDC callback verification failed:", error);
		return secureResponse("Enterprise sign-in verification failed", {
			status: 401,
			headers: { "Cache-Control": "no-store" }
		});
	}

	const authenticated = await STWSecurity.authenticateExternal(session, {
		issuer: discovery.issuer,
		sub: subject,
		email: typeof claims.email === "string" ? claims.email : "",
		emailVerified: claims.email_verified === true
	});
	if (!authenticated) {
		return secureResponse("Your enterprise account is not provisioned for this portal", {
			status: 403,
			headers: { "Cache-Control": "no-store" }
		});
	}

	if (typeof rotateSession !== "function") {
		throw new TypeError("Session rotation is unavailable");
	}
	const replacement = rotateSession(session, true);
	const destination = new URL(replacement.dev ? "/stws" : (pending.returnTo || "/"), url.origin);
	const headers = new Headers({
		Location: destination.href,
		"Cache-Control": "no-store"
	});
	setCookie(headers, {
		name: "sessionId",
		value: replacement.sessionId,
		httpOnly: true,
		secure: url.protocol === "https:",
		sameSite: "Lax"
	});
	return secureResponse(null, { status: 303, headers });
}

function authJsonResponse(body, status = 200, headers = {}) {
	return secureResponse(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			...headers
		}
	});
}

async function readAuthAdminJson(request) {
	if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		const err = new Error("Content-Type must be application/json");
		err.status = 415;
		throw err;
	}
	const origin = request.headers.get("origin");
	if (origin && origin !== new URL(request.url).origin) {
		const err = new Error("Forbidden");
		err.status = 403;
		throw err;
	}
	if (Number(request.headers.get("content-length") || 0) > MAX_ADMIN_BODY_BYTES) {
		const err = new Error("Request body is too large");
		err.status = 413;
		throw err;
	}
	const text = await request.text();
	if (Buffer.byteLength(text, "utf8") > MAX_ADMIN_BODY_BYTES) {
		const err = new Error("Request body is too large");
		err.status = 413;
		throw err;
	}
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		const err = new Error("Invalid JSON");
		err.status = 400;
		throw err;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		const err = new Error("Expected a JSON object");
		err.status = 400;
		throw err;
	}
	return parsed;
}

async function buildAuthAdminState() {
	const stored = await STWSecurity.readConfiguration();
	const config = {};
	for (const [key, fallback] of Object.entries(AUTH_CONFIG_DEFAULTS)) {
		const value = stored[key] ?? envGet(key);
		config[key] = value !== void 0 && value !== "" ? String(value) : fallback;
	}
	const secret = (stored.OIDC_CLIENT_SECRET ?? envGet("OIDC_CLIENT_SECRET", "")).trim();
	config.hasClientSecret = Boolean(secret);
	return {
		configured: Boolean(config.OIDC_ISSUER.trim() && config.OIDC_CLIENT_ID.trim()),
		config
	};
}

function normalizeBooleanInput(value, name) {
	const normalized = String(value ?? "").trim().toLowerCase();
	if (normalized !== "true" && normalized !== "false") {
		throw new TypeError(`${name} must be "true" or "false"`);
	}
	return normalized;
}

async function handleAuthenticationAdminApi(request, session, { fetchImpl = fetch } = {}) {
	if (!session?.roles?.includes("root")) {
		return authJsonResponse({ error: "Forbidden" }, 403);
	}
	const method = request.method.toUpperCase();
	if (method === "GET") {
		return authJsonResponse(await buildAuthAdminState());
	}
	if (method === "PATCH" || method === "PUT") {
		let body;
		try {
			body = await readAuthAdminJson(request);
		} catch (error) {
			return authJsonResponse({ error: error.message }, error.status || 400);
		}
		try {
			const current = await buildAuthAdminState();
			const patch = {};
			for (const key of ["AUTH_LOCAL", "OIDC_LINK_BY_EMAIL"]) {
				if (key in body) patch[key] = normalizeBooleanInput(body[key], key);
			}
			if ("OIDC_ISSUER" in body) {
				const raw = String(body.OIDC_ISSUER ?? "").trim();
				if (raw) validateProviderUrl(raw, "OIDC_ISSUER");
				patch.OIDC_ISSUER = raw;
			}
			if ("OIDC_REDIRECT_URI" in body) {
				const raw = String(body.OIDC_REDIRECT_URI ?? "").trim();
				if (raw) {
					let parsed;
					try {
						parsed = new URL(raw);
					} catch {
						throw new TypeError("Invalid OIDC_REDIRECT_URI URL");
					}
					if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
						throw new TypeError("OIDC_REDIRECT_URI must use HTTP or HTTPS");
					}
				}
				patch.OIDC_REDIRECT_URI = raw;
			}
			for (const key of ["OIDC_CLIENT_ID", "OIDC_SCOPES", "OIDC_LABEL", "OIDC_SUBJECT_CLAIM"]) {
				if (key in body) patch[key] = String(body[key] ?? "").trim();
			}
			if (body.clearClientSecret === true || body.clearClientSecret === "true") {
				patch.OIDC_CLIENT_SECRET = "";
			} else if (typeof body.OIDC_CLIENT_SECRET === "string" && body.OIDC_CLIENT_SECRET.trim()) {
				patch.OIDC_CLIENT_SECRET = body.OIDC_CLIENT_SECRET.trim();
			}

			const effectiveLocal = patch.AUTH_LOCAL ?? current.config.AUTH_LOCAL;
			const effectiveIssuer = patch.OIDC_ISSUER ?? current.config.OIDC_ISSUER;
			const effectiveClientId = patch.OIDC_CLIENT_ID ?? current.config.OIDC_CLIENT_ID;
			if (effectiveLocal === "false" && (!effectiveIssuer.trim() || !effectiveClientId.trim())) {
				return authJsonResponse({
					error: "Configure OIDC_ISSUER and OIDC_CLIENT_ID before disabling local login"
				}, 400);
			}

			if (Object.keys(patch).length) {
				await STWSecurity.updateConfiguration(patch);
				for (const [key, value] of Object.entries(patch)) {
					if (value === "") delete process.env[key];
					else process.env[key] = value;
				}
				resetOidcCache();
				session.setApplicationPlaceholders?.();
			}
			return authJsonResponse({
				...(await buildAuthAdminState()),
				message: "Authentication settings saved."
			});
		} catch (error) {
			const status = error instanceof TypeError ? 400 : 500;
			return authJsonResponse({ error: error.message }, status);
		}
	}
	if (method === "POST") {
		let body;
		try {
			body = await readAuthAdminJson(request);
		} catch (error) {
			return authJsonResponse({ error: error.message }, error.status || 400);
		}
		const urlAction = new URL(request.url).searchParams.get("action") || "";
		if ((body.action || urlAction) !== "test") {
			return authJsonResponse({ error: "Unsupported action" }, 400);
		}
		const state = await buildAuthAdminState();
		const issuer = String(body.OIDC_ISSUER ?? state.config.OIDC_ISSUER ?? "").trim();
		if (!issuer) {
			return authJsonResponse({ error: "OIDC_ISSUER is required to test discovery" }, 400);
		}
		try {
			validateProviderUrl(issuer, "OIDC_ISSUER");
		} catch (error) {
			return authJsonResponse({ error: error.message }, 400);
		}
		try {
			const discovery = await getDiscovery(issuer, fetchImpl);
			const keys = await getJwks(discovery.jwks_uri, fetchImpl, true);
			return authJsonResponse({
				...state,
				ok: true,
				issuer: discovery.issuer,
				authorizationEndpoint: discovery.authorization_endpoint,
				tokenEndpoint: discovery.token_endpoint,
				userinfoEndpoint: discovery.userinfo_endpoint || "",
				jwksKeys: keys.length,
				message: `Discovery succeeded (${discovery.issuer}, ${keys.length} JWKS key(s)).`
			});
		} catch (error) {
			return authJsonResponse({ error: `Discovery failed: ${error.message}` }, 502);
		}
	}
	return authJsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET, POST, PUT, PATCH" });
}

export {
	getOidcLabel,
	handleAuthenticationAdminApi,
	handleOidcRequest,
	isOidcConfigured,
	resetOidcCache,
	verifyIdToken
};
