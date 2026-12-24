import React, { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Video, Clock, X, Bell, Calendar, Sparkles, ChevronRight } from "lucide-react";
import { ActiveAlarmState } from "../services/sessionReminderService";

interface SessionAlarmReminderModalProps {
  alarm: ActiveAlarmState | null;
  onClose: () => void;
  onJoinSession: (session: any) => void;
}

export const SessionAlarmReminderModal: React.FC<SessionAlarmReminderModalProps> = ({
  alarm,
  onClose,
  onJoinSession,
}) => {
  if (!alarm) return null;

  const isLive = alarm.isLive;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-[#1B4370]/70 backdrop-blur-md animate-in fade-in duration-200">
        <motion.div
          initial={{ opacity: 0, scale: 0.9, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.9, y: 20 }}
          transition={{ type: "spring", stiffness: 350, damping: 25 }}
          className="w-full max-w-sm bg-[#1B4370] text-white border border-white/15 rounded-3xl p-5 sm:p-6 shadow-2xl relative overflow-hidden ring-1 ring-white/10"
        >
          {/* Subtle Ambient Glow */}
          <div className="absolute -top-16 -right-16 w-36 h-36 bg-[#A88348]/20 rounded-full blur-2xl pointer-events-none" />
          <div className="absolute -bottom-16 -left-16 w-36 h-36 bg-[#1B4370]/15 rounded-full blur-2xl pointer-events-none" />

          {/* Alarm Header Badge */}
          <div className="flex items-center justify-between gap-2 mb-4 relative z-10">
            <div className="flex items-center gap-2">
              <div className="w-9 h-9 rounded-2xl bg-[#A88348]/20 border border-[#A88348]/40 flex items-center justify-center text-[#E8D5B5] shadow-xs">
                {isLive ? (
                  <Video className="w-4 h-4 animate-pulse" />
                ) : (
                  <Bell className="w-4 h-4" />
                )}
              </div>
              <div>
                <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-[#E8D5B5] block">
                  {isLive ? "LIVE SESSION ALERT" : "SESSION ALARM"}
                </span>
                <span className="text-xs font-semibold text-white/90">
                  SwapSkill Reminder
                </span>
              </div>
            </div>

            <button
              onClick={onClose}
              className="w-7 h-7 rounded-xl bg-white/10 hover:bg-white/15 text-slate-300 hover:text-white flex items-center justify-center transition cursor-pointer"
              title="Dismiss"
              aria-label="Dismiss Alarm"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Core Content */}
          <div className="space-y-3.5 relative z-10">
            <div>
              <h3 className="font-display text-lg font-bold text-white tracking-tight leading-snug">
                {isLive
                  ? `Your session is Live Now!`
                  : `Your ${alarm.skillName} Skill Swap starts in ${alarm.minutesRemaining || 10} minutes.`}
              </h3>
              <p className="text-xs text-slate-300 mt-1">
                With <strong className="text-white font-medium">{alarm.partnerName}</strong>
              </p>
            </div>

            {/* Session Metadata Card */}
            <div className="p-3 bg-[#133154] border border-white/10 rounded-2xl flex flex-col gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-200">
                <Calendar className="w-3.5 h-3.5 text-[#E8D5B5] shrink-0" />
                <span className="font-medium text-[11px] text-white">{alarm.timeString}</span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-white/10">
                <span>Skill: <strong className="text-slate-200">{alarm.skillName}</strong></span>
                <span>Duration: <strong className="text-slate-200">{alarm.duration}m</strong></span>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="pt-2 flex flex-col sm:flex-row items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="w-full sm:w-1/3 h-11 bg-white/10 hover:bg-white/15 active:bg-white/20 text-slate-200 rounded-2xl text-xs font-semibold transition cursor-pointer flex items-center justify-center"
              >
                Dismiss
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onJoinSession(alarm.session);
                }}
                className={`w-full sm:w-2/3 h-11 active:scale-98 text-white rounded-2xl text-xs font-bold transition shadow-lg cursor-pointer flex items-center justify-center gap-2 ${
                  isLive
                    ? "bg-[#1B4370] hover:bg-[#133154] shadow-[#1B4370]/25"
                    : "bg-[#A88348] hover:bg-[#8C6D3A] shadow-[#A88348]/25"
                }`}
              >
                {isLive ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                    <Video className="w-3.5 h-3.5" />
                    <span>Join Live Swap</span>
                  </>
                ) : (
                  <>
                    <Video className="w-3.5 h-3.5" />
                    <span>Join Session</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

interface PermissionRequestModalProps {
  isOpen: boolean;
  onGrant: () => void;
  onDismiss: () => void;
}

export const NotificationPermissionExplainModal: React.FC<PermissionRequestModalProps> = ({
  isOpen,
  onGrant,
  onDismiss,
}) => {
  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-[#1B4370]/55 backdrop-blur-xs">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.95 }}
          className="w-full max-w-sm bg-[#FFFFFF] text-[#15202E] border border-[#E2E8F0] rounded-3xl p-5 shadow-2xl relative"
        >
          <div className="w-10 h-10 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] flex items-center justify-center mb-3">
            <Bell className="w-5 h-5" />
          </div>

          <h3 className="font-display text-base font-bold text-[#15202E]">Enable Call & Push Notifications</h3>
          <p className="text-xs text-[#526275] mt-1.5 leading-relaxed">
            Allow camera, microphone, and notifications so you receive incoming video calls, partner messages, and session reminders even when your screen is locked.
          </p>

          <div className="flex gap-2 mt-4">
            <button
              onClick={onDismiss}
              className="ss-btn ss-btn-secondary ss-btn-md flex-1"
            >
              Later
            </button>
            <button
              onClick={onGrant}
              className="ss-btn ss-btn-primary ss-btn-md flex-1"
            >
              Allow Permissions
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

interface GlobalStartingSoonBannerProps {
  session: any | null;
  currentUserId: string;
  onJoinLive: (session: any) => void;
  onViewSession: (session: any) => void;
  onDismiss: (sessionId: string) => void;
}

export const GlobalStartingSoonBanner: React.FC<GlobalStartingSoonBannerProps> = ({
  session,
  currentUserId,
  onJoinLive,
  onViewSession,
  onDismiss,
}) => {
  if (!session) return null;

  const isTeacher = session.teacherId === currentUserId;
  const partnerName = isTeacher
    ? session.learnerName || session.studentName || "Swap Partner"
    : session.teacherName || "Swap Partner";
  const skillName = session.skillName || session.skill || "Skill Swap";

  const schedMs = session.scheduledTime?.seconds
    ? session.scheduledTime.seconds * 1000
    : session.scheduledTime?.toDate
    ? session.scheduledTime.toDate().getTime()
    : new Date(session.scheduledTime).getTime();

  const now = Date.now();
  const diffMs = schedMs - now;
  const diffMins = Math.floor(diffMs / 60000);
  // A session is ONLY live if actively marked live with real active participants
  const isLive = session.isLive === true && Array.isArray(session.liveParticipants) && session.liveParticipants.length > 0;

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      className="w-full bg-[#1B4370] text-white border-b border-white/15 z-30 shrink-0 shadow-md pt-safe"
      style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 0px)" }}
    >
      <div className="max-w-4xl mx-auto px-4 py-2.5 sm:py-2 flex items-center justify-between gap-2.5 text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
              isLive
                ? "bg-[#1B4370]/35 text-[#D4DEC9]"
                : "bg-[#A88348]/25 text-[#E8D5B5]"
            }`}
          >
            {isLive ? (
              <Video className="w-3.5 h-3.5 animate-pulse" />
            ) : (
              <Clock className="w-3.5 h-3.5 animate-pulse" />
            )}
          </div>
          <div className="min-w-0 flex items-center gap-2">
            <span
              className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md shrink-0 ${
                isLive
                  ? "bg-[#1B4370]/35 text-[#D4DEC9]"
                  : "bg-[#A88348]/25 text-[#E8D5B5]"
              }`}
            >
              {isLive ? "Live Now" : diffMins > 0 ? `Starts in ${diffMins}m` : "Ready to Start"}
            </span>
            <span className="truncate text-slate-300">
              <strong className="text-white font-medium">{partnerName}</strong> • {skillName}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isLive ? (
            <button
              onClick={() => onJoinLive(session)}
              className="px-3 py-1 bg-[#1B4370] hover:bg-[#133154] text-white font-semibold rounded-lg text-xs transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Video className="w-3 h-3" />
              <span>Join Live</span>
            </button>
          ) : (
            <button
              onClick={() => onJoinLive(session)}
              className="px-3 py-1 bg-[#A88348] hover:bg-[#8C6D3A] text-white font-semibold rounded-lg text-xs transition-colors flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Video className="w-3 h-3" />
              <span>Start Call</span>
            </button>
          )}

          <button
            onClick={() => onViewSession(session)}
            className="h-7 px-2.5 bg-white/10 hover:bg-white/15 text-slate-200 rounded-lg font-medium text-xs flex items-center gap-1 transition cursor-pointer"
          >
            <span>View</span>
          </button>

          <button
            onClick={() => onDismiss(session.id)}
            className="w-6 h-6 rounded-md hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition cursor-pointer"
            title="Dismiss top banner"
            aria-label="Dismiss banner"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </motion.div>
  );
};
