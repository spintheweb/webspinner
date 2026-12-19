/**
 * @fileoverview Shared network safety guards for outbound HTTP requests.
 *
 * Provides hostname classification to block private, loopback, link-local,
 * carrier-grade NAT, and non-standard numeric IP representations when
 * fetching remote resources.
 *
 * @author Giancarlo Trevisan
 * @version 1.0.0
 * @module stwNetGuard
 * @license AGPL-3.0-or-later
 */

function isPrivateOrLoopbackHost(hostname) {
	const host = String(hostname ?? "").replace(/^\[|\]$/g, "").toLowerCase();
	if (!host) return true;
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))
		return true;
	if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) return true;
	const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (ipv4) {
		const [, a, b, c, d] = ipv4.map(Number);
		if ([a, b, c, d].some(octet => octet < 0 || octet > 255)) return true;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		return false;
	}
	if (host.includes(":")) {
		const bare = host.split("%", 1)[0];
		if (bare === "::" || bare === "::1") return true;
		if (bare.startsWith("::ffff:")) {
			const mapped = bare.slice("::ffff:".length);
			if (isPrivateOrLoopbackHost(mapped)) return true;
			const hexMapped = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
			if (hexMapped) {
				const hi = parseInt(hexMapped[1], 16), lo = parseInt(hexMapped[2], 16);
				const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
				return isPrivateOrLoopbackHost(dotted);
			}
		}
		const firstHextet = bare.split(":", 1)[0];
		if (/^f[cd]/i.test(firstHextet) || /^fe[89ab]/i.test(firstHextet)) return true;
	}
	return false;
}

export { isPrivateOrLoopbackHost };
