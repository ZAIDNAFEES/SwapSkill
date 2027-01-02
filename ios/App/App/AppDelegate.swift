import UIKit
import Capacitor
import CallKit
import PushKit
import AVFoundation

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, PKPushRegistryDelegate, CXProviderDelegate {

    var window: UIWindow?
    static weak var shared: AppDelegate?

    var voipRegistry: PKPushRegistry?
    var callKitProvider: CXProvider?
    var callKitController: CXCallController?
    var currentCallUUID: UUID?
    var currentCallIdString: String?
    var currentVoipToken: String?
    var pendingCallAction: [String: Any]?
    var callIdToUUIDMap: [String: UUID] = [:]
    var uuidToCallIdMap: [UUID: String] = [:]
    var reportedCallIds = Set<String>()
    var terminatedCallIds = Set<String>()
    var authorizedDeepLinkCallIds = Set<String>()

    private func isValidCallId(_ callId: String?) -> Bool {
        guard let raw = callId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              raw.count <= 128,
              !raw.contains("..") else {
            return false
        }
        return raw.allSatisfy { ch in
            ch.isLetter || ch.isNumber || ch == "_" || ch == "-" || ch == "." || ch == ":"
        }
    }

    private func sanitizeCallId(_ callId: String?) -> String {
        guard let raw = callId?.trimmingCharacters(in: .whitespacesAndNewlines) else { return "" }
        let filtered = String(raw.filter { ch in
            ch.isLetter || ch.isNumber || ch == "_" || ch == "-" || ch == "." || ch == ":"
        }.prefix(128))
        return isValidCallId(filtered) ? filtered : ""
    }

    private func parseTimestampMs(_ value: Any?) -> Int64? {
        if let n = value as? NSNumber {
            let ms = n.int64Value
            return ms > 0 ? ms : nil
        }
        if let s = value as? String {
            let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if let ms = Int64(trimmed), ms > 0 { return ms }
            if let d = Double(trimmed), d.isFinite, d > 0 { return Int64(d) }
        }
        return nil
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        AppDelegate.shared = self

        // 1. Initialize CallKit Provider with video and generic caller handle support
        let providerConfig = CXProviderConfiguration(localizedName: "SwapSkill")
        providerConfig.supportsVideo = true
        providerConfig.maximumCallsPerCallGroup = 1
        providerConfig.supportedHandleTypes = [.generic]
        providerConfig.iconTemplateImageData = UIImage(named: "AppIcon")?.pngData()

        self.callKitProvider = CXProvider(configuration: providerConfig)
        self.callKitProvider?.setDelegate(self, queue: nil)
        self.callKitController = CXCallController()

        // 2. Initialize PushKit for native VoIP incoming calls
        self.voipRegistry = PKPushRegistry(queue: DispatchQueue.main)
        self.voipRegistry?.delegate = self
        self.voipRegistry?.desiredPushTypes = [.voIP]

        // Check if token was previously persisted
        self.currentVoipToken = UserDefaults.standard.string(forKey: "swapskill_voip_token")

        return true
    }

    // MARK: - PKPushRegistryDelegate

    func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
        let tokenParts = credentials.token.map { data in String(format: "%02.2hhx", data) }
        let tokenString = tokenParts.joined()
        self.currentVoipToken = tokenString
        UserDefaults.standard.set(tokenString, forKey: "swapskill_voip_token")
        NotificationCenter.default.post(name: NSNotification.Name("SwapSkillVoIPTokenUpdated"), object: tokenString)
        CallKitPlugin.sharedInstance?.notifyVoipTokenUpdated(token: tokenString)
        print("[PushKit] VoIP token registered")
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        self.currentVoipToken = nil
        UserDefaults.standard.removeObject(forKey: "swapskill_voip_token")
        print("[PushKit] VoIP token invalidated")
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        let dict = payload.dictionaryPayload
        let data = (dict["data"] as? [String: Any]) ?? dict
        let pushType = ((data["type"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        let rawCallId = data["callId"] as? String
        let callId = sanitizeCallId(rawCallId)

        // Handle terminal VoIP signals strictly scoped to exact callId
        if pushType == "call_cancelled" || pushType == "call_ended" || pushType == "call_rejected" || pushType == "call_missed" {
            if !callId.isEmpty {
                self.terminatedCallIds.insert(callId)
                self.endCallKitCall(uuidString: callId)
            }
            completion()
            return
        }

        // Require explicit incoming_call type for CallKit incoming call presentation
        if pushType != "incoming_call" {
            print("[CallKit] Ignoring VoIP push with unexpected type=\(pushType)")
            completion()
            return
        }

        // Reject missing/invalid callId, already-terminated calls, or duplicate CallKit pushes
        if callId.isEmpty {
            print("[CallKit] Ignoring VoIP push with missing or invalid callId")
            completion()
            return
        }

        let callerId = ((data["callerId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let receiverId = ((data["receiverId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if callerId.isEmpty {
            print("[CallKit] Ignoring VoIP push missing callerId callId=\(callId)")
            completion()
            return
        }
        let cachedUid = (UserDefaults.standard.string(forKey: "swapskill_current_user_id") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !cachedUid.isEmpty {
            if callerId == cachedUid {
                print("[CallKit] Ignoring self VoIP push callId=\(callId)")
                completion()
                return
            }
            if !receiverId.isEmpty && receiverId != cachedUid {
                print("[CallKit] Ignoring VoIP push for wrong receiver callId=\(callId)")
                completion()
                return
            }
        }

        if self.terminatedCallIds.contains(callId) || self.reportedCallIds.contains(callId) {
            print("[CallKit] Call \(callId) already reported or terminated. Skipping duplicate.")
            completion()
            return
        }

        // Require a valid fresh incoming call timestamp (max age 45s, max future skew 60s)
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        guard let tsMs = parseTimestampMs(data["timestamp"] ?? data["createdTimestamp"]), tsMs > 0 else {
            print("[CallKit] Rejecting VoIP push missing valid timestamp callId=\(callId)")
            completion()
            return
        }
        let ageMs = nowMs - tsMs
        if ageMs > 45_000 {
            print("[CallKit] Rejecting stale VoIP push callId=\(callId) ageMs=\(ageMs)")
            self.terminatedCallIds.insert(callId)
            completion()
            return
        }
        if -ageMs > 60_000 {
            print("[CallKit] Rejecting future-skewed VoIP push callId=\(callId)")
            completion()
            return
        }

        let rawCallerName = (data["callerName"] as? String) ?? "Skill Swap Partner"
        let callerName = String(rawCallerName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        let hasVideo = (data["callType"] as? String) == "video"

        self.reportedCallIds.insert(callId)

        let uuid = self.callIdToUUIDMap[callId] ?? UUID()
        self.callIdToUUIDMap[callId] = uuid
        self.uuidToCallIdMap[uuid] = callId
        self.currentCallIdString = callId
        self.currentCallUUID = uuid

        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: callerName.isEmpty ? "Skill Swap Partner" : callerName)
        update.localizedCallerName = callerName.isEmpty ? "Skill Swap Partner" : callerName
        update.hasVideo = hasVideo
        update.supportsDTMF = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false

        print("[CallKit] Reporting new incoming call callId=\(callId)")
        self.callKitProvider?.reportNewIncomingCall(with: uuid, update: update) { error in
            if let error = error {
                print("[CallKit] Error reporting incoming call: \(error.localizedDescription)")
                self.reportedCallIds.remove(callId)
                self.callIdToUUIDMap.removeValue(forKey: callId)
                self.uuidToCallIdMap.removeValue(forKey: uuid)
                if self.currentCallUUID == uuid {
                    self.currentCallUUID = nil
                    self.currentCallIdString = nil
                }
            }
            completion()
        }
    }

    // MARK: - CXProviderDelegate

    func providerDidReset(_ provider: CXProvider) {
        self.currentCallUUID = nil
        self.currentCallIdString = nil
        self.pendingCallAction = nil
        self.callIdToUUIDMap.removeAll()
        self.uuidToCallIdMap.removeAll()
        self.reportedCallIds.removeAll()
        self.terminatedCallIds.removeAll()
        self.authorizedDeepLinkCallIds.removeAll()
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        action.fulfill()
        let rawCallId = self.uuidToCallIdMap[action.callUUID]
            ?? (action.callUUID == self.currentCallUUID ? self.currentCallIdString : nil)
        let callId = sanitizeCallId(rawCallId)
        guard !callId.isEmpty, !self.terminatedCallIds.contains(callId) else {
            return
        }

        let encodedCallId = callId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? callId
        self.currentCallUUID = action.callUUID
        self.currentCallIdString = callId
        self.pendingCallAction = ["action": "answer", "callId": callId, "timestamp": Date().timeIntervalSince1970]
        self.authorizedDeepLinkCallIds.insert(callId)

        // Notify native bridge plugin directly
        CallKitPlugin.sharedInstance?.notifyCallAnswered(callId: callId)

        // When user answers from CallKit screen (even on lock screen), open app directly into active call
        if !encodedCallId.isEmpty, let url = URL(string: "swapskill://call/\(encodedCallId)?autoAccept=true") {
            DispatchQueue.main.async {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
        NotificationCenter.default.post(name: NSNotification.Name("SwapSkillCallAnswered"), object: callId)
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        action.fulfill()
        let rawCallId = self.uuidToCallIdMap[action.callUUID]
            ?? (action.callUUID == self.currentCallUUID ? self.currentCallIdString : nil)
        let callId = sanitizeCallId(rawCallId)

        // Scope cleanup strictly to action.callUUID / resolved callId
        self.uuidToCallIdMap.removeValue(forKey: action.callUUID)
        if !callId.isEmpty {
            self.terminatedCallIds.insert(callId)
            self.callIdToUUIDMap.removeValue(forKey: callId)
            self.reportedCallIds.remove(callId)
            self.authorizedDeepLinkCallIds.remove(callId)

            let encodedCallId = callId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? callId
            self.pendingCallAction = ["action": "decline", "callId": callId, "timestamp": Date().timeIntervalSince1970]
            CallKitPlugin.sharedInstance?.notifyCallDeclined(callId: callId)

            if !encodedCallId.isEmpty, let url = URL(string: "swapskill://call/\(encodedCallId)?action=decline") {
                DispatchQueue.main.async {
                    UIApplication.shared.open(url, options: [:], completionHandler: nil)
                }
            }
            NotificationCenter.default.post(name: NSNotification.Name("SwapSkillCallEnded"), object: callId)
        }

        if self.currentCallUUID == action.callUUID {
            self.currentCallUUID = nil
            self.currentCallIdString = nil
        }
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        do {
            try audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker])
            try audioSession.setActive(true)
        } catch {
            print("[CallKit] Failed to configure audio session: \(error)")
        }
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        do {
            try audioSession.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {}
    }

    // MARK: - Public CallKit Controls

    func endCallKitCall(uuidString: String?) {
        guard let raw = uuidString?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return
        }

        var targetUuid: UUID? = nil
        var resolvedCallId = ""

        if let mapped = self.callIdToUUIDMap[raw] {
            targetUuid = mapped
            resolvedCallId = raw
        } else if let parsed = UUID(uuidString: raw),
                  let mappedCid = self.uuidToCallIdMap[parsed] {
            targetUuid = parsed
            resolvedCallId = mappedCid
        } else if isValidCallId(raw) {
            // Track termination even if no CallKit screen was currently active for this callId
            self.terminatedCallIds.insert(raw)
            return
        } else {
            return
        }

        guard let uuid = targetUuid else { return }

        let endAction = CXEndCallAction(call: uuid)
        let transaction = CXTransaction(action: endAction)
        self.callKitController?.request(transaction) { error in
            if let error = error {
                print("[CallKit] Error requesting end call: \(error.localizedDescription)")
            }
        }

        self.uuidToCallIdMap.removeValue(forKey: uuid)
        if !resolvedCallId.isEmpty {
            self.terminatedCallIds.insert(resolvedCallId)
            self.reportedCallIds.remove(resolvedCallId)
            self.callIdToUUIDMap.removeValue(forKey: resolvedCallId)
            self.authorizedDeepLinkCallIds.remove(resolvedCallId)
        }

        if self.currentCallUUID == uuid {
            self.currentCallUUID = nil
            self.currentCallIdString = nil
        }
    }

    func reportCallConnected(uuidString: String?) {
        guard let raw = uuidString?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return
        }

        var targetUuid: UUID? = nil
        if let mapped = self.callIdToUUIDMap[raw] {
            targetUuid = mapped
        } else if let parsed = UUID(uuidString: raw), self.uuidToCallIdMap[parsed] != nil {
            targetUuid = parsed
        }
        guard let uuid = targetUuid else { return }
        self.callKitProvider?.reportOutgoingCall(with: uuid, connectedAt: Date())
    }

    // MARK: - Application Lifecycle & URLs

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationDidBecomeActive(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    func isSafeIncomingUrl(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme != "swapskill" {
            return true
        }
        let host = url.host?.lowercased() ?? ""
        if host == "call" {
            let cleanId = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard isValidCallId(cleanId), !self.terminatedCallIds.contains(cleanId) else {
                return false
            }
            if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
               let items = comps.queryItems {
                let wantsAutoAccept = items.contains { ($0.name == "autoAccept" || $0.name == "alreadyAccepted") && $0.value == "true" }
                if wantsAutoAccept && !self.authorizedDeepLinkCallIds.contains(cleanId) {
                    print("[Security] Blocked unauthorized autoAccept call deep link for callId=\(cleanId)")
                    return false
                }
            }
        }
        return true
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        guard isSafeIncomingUrl(url) else {
            return false
        }
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}
