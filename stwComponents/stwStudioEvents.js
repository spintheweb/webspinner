/**
 * @fileoverview Tracks Studio connections and broadcasts element and tree changes.
 *
 * Sends lock and deletion events to sessions that can access the affected
 * elements, and tree-change events to developer and SEO sessions.
 *
 * @author Copilot
 * @version 1.0.0
 * @module stwStudioEvents
 * @license AGPL-3.0-or-later
 */
import { WebSocket } from "ws";
import { STWPortal } from "../stwElements/stwPortal.js";
import { canDevelopElement } from "./stwWebbaselets.js";

const connections = new Set();

function registerStudioConnection(socket, session) {
	const connection = { socket, session };
	connections.add(connection);
	return () => connections.delete(connection);
}

function canReadElement(session, element) {
	return canDevelopElement(session, element) ||
		(element instanceof STWPortal && session.roles.includes("developer") &&
			(session.roles.includes("leaddeveloper") || session.roles.includes("root"))) ||
		(session.roles.includes("seo") && Boolean(element.isVisible(session, "seo") & 1));
}

function send(socket, message) {
	try {
		socket.send(JSON.stringify(message), error => {
			if (error) console.error("Could not broadcast Studio event:", error);
		});
	} catch (error) {
		console.error("Could not broadcast Studio event:", error);
	}
}

function broadcastElementBlock(element, ownerSessionId) {
	for (const { socket, session } of connections) {
		if (socket.readyState !== WebSocket.OPEN || !canReadElement(session, element)) continue;
		send(socket, {
			method: "STW_BLOCK", id: element.uuid, blocked: Boolean(element.blocked),
			own: Boolean(element.blocked) && Boolean(ownerSessionId) &&
				ownerSessionId === session.sessionId && element.blocked === session.user
		});
	}
}

function broadcastElementDeletion(element) {
	const elements = [];
	const collect = current => {
		elements.push(current);
		current.children.forEach(collect);
	};
	collect(element);
	for (const { socket, session } of connections) {
		if (socket.readyState !== WebSocket.OPEN) continue;
		const ids = elements.filter(item => canReadElement(session, item)).map(item => item.uuid);
		if (ids.length) send(socket, { method: "STW_DELETED", ids });
	}
}

function broadcastStudioTreeChange() {
	for (const { socket, session } of connections) {
		if (socket.readyState === WebSocket.OPEN &&
			session.roles.some(role => role === "developer" || role === "seo")) {
			send(socket, { method: "STW_TREE_CHANGED" });
		}
	}
}

function sendStudioMessage(session, message, severity = "info") {
	if (!session?.sessionId || !message) return;
	for (const { socket, session: target } of connections) {
		if (socket.readyState !== WebSocket.OPEN || target?.sessionId !== session.sessionId) continue;
		send(socket, { method: "STW_MESSAGE", message: String(message), severity });
	}
}

export { registerStudioConnection, broadcastElementBlock, broadcastElementDeletion, broadcastStudioTreeChange, sendStudioMessage };
