/**
 * Active Chat & Visibility Tracking Service
 * 
 * Provides centralized, real-time tracking of whether a chat is currently
 * open and actively viewed by the user. Used to suppress push/in-app notifications
 * for the chat that is currently visible on screen, while preserving notifications
 * for background, screen-off, closed app, or other conversations.
 */

class ActiveChatTrackingService {
  private activeChatId: string | null = null;
  private activePartnerId: string | null = null;
  private activeParticipantIds: Set<string> = new Set();
  private activeMergedIds: Set<string> = new Set();
  private isMessagesTabActive = false;
  private listeners: ((chatId: string | null) => void)[] = [];
  private tabListeners: ((isMessagesTab: boolean) => void)[] = [];

  public onActiveChatChange(listener: (chatId: string | null) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  public onTabChange(listener: (isMessagesTab: boolean) => void): () => void {
    this.tabListeners.push(listener);
    return () => {
      this.tabListeners = this.tabListeners.filter(l => l !== listener);
    };
  }

  private notifyListeners(): void {
    this.listeners.forEach(l => {
      try {
        l(this.activeChatId);
      } catch (err) {
        console.error("Error in activeChatTrackingService listener:", err);
      }
    });
  }

  private notifyTabListeners(): void {
    this.tabListeners.forEach(l => {
      try {
        l(this.isMessagesTabActive);
      } catch (err) {
        console.error("Error in activeChatTrackingService tab listener:", err);
      }
    });
  }

  /**
   * Updates the currently open chat in the UI.
   * Pass null or empty chatId when the chat is closed/exited.
   */
  public setActiveChat(params: {
    chatId: string | null;
    partnerId?: string | null;
    participantIds?: string[];
    mergedChatIds?: string[];
  } | null): void {
    const targetChatId = params?.chatId || null;
    const targetPartnerId = params?.partnerId || null;
    const targetMerged = Array.isArray(params?.mergedChatIds) ? params!.mergedChatIds!.filter(Boolean) : [];

    if (!targetChatId) {
      if (this.activeChatId === null && this.activePartnerId === null && this.activeMergedIds.size === 0) {
        return;
      }
      this.activeChatId = null;
      this.activePartnerId = null;
      this.activeParticipantIds.clear();
      this.activeMergedIds.clear();
      this.notifyListeners();
      return;
    }

    const sameMerged =
      this.activeMergedIds.size === targetMerged.length &&
      targetMerged.every((id) => this.activeMergedIds.has(id));
    if (this.activeChatId === targetChatId && this.activePartnerId === targetPartnerId && sameMerged) {
      return;
    }

    this.activeChatId = targetChatId;
    this.activePartnerId = targetPartnerId;
    this.activeParticipantIds = new Set(params?.participantIds || []);
    if (params?.partnerId) {
      this.activeParticipantIds.add(params.partnerId);
    }
    this.activeMergedIds = new Set(targetMerged);
    this.notifyListeners();
  }

  /**
   * Updates whether the main Messages navigation tab is currently visible
   */
  public setTab(tab: string): void {
    const next = tab === "messages";
    if (this.isMessagesTabActive !== next) {
      this.isMessagesTabActive = next;
      this.notifyTabListeners();
    }
  }

  public getActiveChatId(): string | null {
    return this.activeChatId;
  }

  public getActivePartnerId(): string | null {
    return this.activePartnerId;
  }

  /**
   * Determines if a specific chat is currently open and visible on screen.
   * Returns true ONLY when:
   * 1. The document/app is visible in the foreground (not screen-off or backgrounded).
   * 2. The Messages tab is active.
   * 3. A chat is actively open.
   * 4. The incoming message matches the active chat ID, merged chat IDs, or partner/participant.
   */
  public isChatCurrentlyOpenAndVisible(chatId?: string | null, senderId?: string | null): boolean {
    // 1. If screen is off, minimized, or document is hidden -> NOT visible (notifications MUST trigger)
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      return false;
    }

    // 2. User must be in the messages tab
    if (!this.isMessagesTabActive) {
      return false;
    }

    // 3. User must have a chat open
    if (!this.activeChatId) {
      return false;
    }

    // 4. Check chat ID equality, merged aliases, or canonical relationship
    if (chatId) {
      if (chatId === this.activeChatId) return true;
      if (this.activeMergedIds.has(chatId)) return true;
      if (this.activeChatId.includes(chatId) || chatId.includes(this.activeChatId)) return true;
    }

    // 5. Check sender ID against active partner or participant IDs
    if (senderId) {
      if (this.activePartnerId && this.activePartnerId === senderId) {
        return true;
      }
      if (this.activeParticipantIds.has(senderId)) {
        return true;
      }
      if (this.activeChatId.includes(senderId)) {
        return true;
      }
    }

    return false;
  }
}

export const activeChatTrackingService = new ActiveChatTrackingService();
