import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

test("Phase 3: ChatCallModal delays 'Connecting...' past 3 seconds and never shows it immediately", () => {
  const modal = read("src/components/ChatCallModal.tsx");

  const delayMatch = modal.match(
    /const scheduleDelayedConnectingStatus[\s\S]*?setStatusText\("Connecting\.\.\."\);[\s\S]*?\},\s*(\d+)\);/
  );
  assert.ok(delayMatch, "scheduleDelayedConnectingStatus timer must exist");
  const delayMs = Number(delayMatch[1]);
  assert.ok(delayMs > 3000, `Expected 'Connecting...' delay > 3000ms, got ${delayMs}ms`);

  // Must not immediately set "Connecting..." on retry, reattach, or network recovery
  assert.doesNotMatch(
    modal,
    /setStatusText\(callStageRef\.current === "connected" \|\| hasMarkedConnectedRef\.current \? "" : "Connecting[….]+"\)/
  );
  assert.doesNotMatch(
    modal,
    /setStatusText\(existingSession\.callStage === "connected" \? "" : "Connecting\.\.\."\)/
  );
  assert.doesNotMatch(modal, /setStatusText\(isCaller \? "Calling\.\.\." : "Connecting\.\.\."\)/);
});

test("Phase 3: ChatCallModal starts call timer only after confirmTransportAndMediaConnected verifies media flow", () => {
  const modal = read("src/components/ChatCallModal.tsx");

  // Confirm confirmPeerConnected does not short-circuit on pc.connectionState === "connected"
  const fnStart = modal.indexOf("const confirmPeerConnected = useCallback");
  const fnEnd = modal.indexOf("const performCleanup = useCallback", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, "confirmPeerConnected block must exist");
  const fnBody = modal.slice(fnStart, fnEnd);
  assert.doesNotMatch(fnBody, /if\s*\(\s*webrtc\.getConnectionState\(\)\s*===\s*"connected"\s*\)/);
  assert.match(fnBody, /confirmTransportAndMediaConnected\(webrtc,\s*"ChatCall"\)/);

  // Only confirmPeerConnected may invoke local markCallConnected(
  const calls = modal.match(/(?<!\.)\bmarkCallConnected\(/g) || [];
  assert.equal(calls.length, 1, `Expected markCallConnected() to be called only inside confirmPeerConnected, found ${calls.length}`);

  // Must not backdate connectedAtMsRef to acceptedAt before real media flows
  assert.doesNotMatch(modal, /connectedAtMsRef\.current\s*=\s*(?:acceptedAt|callData\.acceptedAt)/);
});

test("Phase 3: Callee pre-connect does not capture or send mic/camera media before Accept", () => {
  const preconnect = read("src/services/callPreconnectService.ts");
  assert.match(preconnect, /initPeerConnection\(iceServers,\s*null,/);
  assert.match(preconnect, /allowTracklessSendRecv:\s*true/);
  assert.match(preconnect, /setCallPreAnswer\(callId,\s*answer\)/);
  assert.doesNotMatch(preconnect, /getUserMedia|acquireCallMediaStream/);
});

test("Phase 3: Hang-up / cancel avoids redundant bye echo and wakes locked/background devices", () => {
  const modal = read("src/components/ChatCallModal.tsx");
  assert.match(modal, /reason\s*!==\s*"Call was cancelled"/);
  assert.match(modal, /webrtcRef\.current\?\.sendControlMessage\(\{\s*type:\s*"bye",\s*callId\s*\}\)/);

  const callsHandlers = read("server/callsHandlers.ts");
  assert.match(callsHandlers, /direct_boot_ok:\s*true/);
  assert.match(callsHandlers, /"apns-push-type":\s*"background"/);
});

test("Phase 3: APNs VoIP payload matches iOS AppDelegate requirements and is sent ONLY for incoming_call", () => {
  const apns = read("server/apnsVoipService.ts");
  assert.match(apns, /type:\s*options\.type\s*\|\|\s*"incoming_call"/);
  assert.match(apns, /receiverId:\s*options\.receiverId\s*\|\|\s*""/);

  const appDelegate = read("ios/App/App/AppDelegate.swift");
  assert.match(appDelegate, /if pushType != "incoming_call"/);

  const notifHandlers = read("server/notificationsHandlers.ts");
  assert.match(notifHandlers, /import\s*\{\s*sendApnsVoipPush\s*\}\s*from\s*"\.\/apnsVoipService\.js"/);
  assert.match(notifHandlers, /const uniqueVoipTokens = isIncomingCall/);
  assert.match(notifHandlers, /if\s*\(uniqueVoipTokens\.length > 0 && isIncomingCall\)/);
  assert.match(notifHandlers, /type:\s*"incoming_call"/);
  assert.match(notifHandlers, /receiverId:\s*resolvedRecipientId/);
});
