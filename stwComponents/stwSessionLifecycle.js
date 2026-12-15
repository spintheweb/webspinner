/**
 * @fileoverview Expires inactive sessions and releases their resources.
 */
import { debugLog, envGet } from "./stwConfig.js";
import { releaseSessionBlocks } from "./stwWBOLApi.js";

const SESSION_CLEANUP_GRACE_PERIOD_MS = 30_000;
const SESSION_SWEEP_INTERVAL_MS = 30_000;
const DEFAULT_SESSION_TIMEOUT_HOURS = 1;
const DEFAULT_SESSION_TIMEOUT_MS = DEFAULT_SESSION_TIMEOUT_HOURS * 60 * 60 * 1000;

function readSessionTimeout() {
	const value = envGet("SESSION_TIMEOUT", String(DEFAULT_SESSION_TIMEOUT_HOURS)).trim();
	const milliseconds = Number(value) * 60 * 60 * 1000;
	if (!value || !Number.isFinite(milliseconds) || milliseconds < 1)
		throw new TypeError("SESSION_TIMEOUT must be a positive number of hours");
	return milliseconds;
}

function cancelSessionCleanup(session) {
	if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
	session.cleanupTimer = undefined;
}

function removeSession(session, sessions) {
	if (sessions.get(session.sessionId) !== session) return false;
	sessions.delete(session.sessionId);
	cancelSessionCleanup(session);
	releaseSessionBlocks(session);
	const sockets = [...session.sockets.values()];
	session.sockets.clear();
	for (const socket of sockets) {
		try {
			socket.terminate();
		} catch (error) {
			console.error("Could not terminate expired session socket:", error);
		}
	}
	debugLog(`${(new Date()).toISOString()}: Session removed: [${session.sessionId}]`);
	return true;
}

function touchSession(session, sessions, timeoutMs, now = Date.now()) {
	if (now - session.lastActivity >= timeoutMs) {
		removeSession(session, sessions);
		return false;
	}
	session.lastActivity = now;
	return true;
}

function scheduleSessionCleanup(session, sessions) {
	cancelSessionCleanup(session);
	session.cleanupTimer = setTimeout(() => {
		session.cleanupTimer = undefined;
		if (session.sockets.size === 0) removeSession(session, sessions);
	}, SESSION_CLEANUP_GRACE_PERIOD_MS);
	session.cleanupTimer.unref?.();
}

function startSessionCleanup(sessions, timeoutMs) {
	const timer = setInterval(() => {
		const now = Date.now();
		for (const session of sessions.values()) {
			if (now - session.lastActivity >= timeoutMs) removeSession(session, sessions);
		}
	}, Math.min(SESSION_SWEEP_INTERVAL_MS, timeoutMs));
	timer.unref?.();
	return timer;
}

export {
	DEFAULT_SESSION_TIMEOUT_MS,
	cancelSessionCleanup,
	readSessionTimeout,
	removeSession,
	scheduleSessionCleanup,
	startSessionCleanup,
	touchSession
};
