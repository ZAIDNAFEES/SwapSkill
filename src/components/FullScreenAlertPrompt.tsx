import React from "react";
import { motion, AnimatePresence } from "motion/react";
import { PhoneCall } from "lucide-react";

interface FullScreenAlertPromptProps {
  isOpen: boolean;
  onEnable: () => void;
  onDismiss: () => void;
}

export const FullScreenAlertPrompt: React.FC<FullScreenAlertPromptProps> = ({
  isOpen,
  onEnable,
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
            <PhoneCall className="w-5 h-5" />
          </div>

          <h3 className="font-display text-base font-bold text-[#15202E]">
            Show incoming calls on the full screen
          </h3>
          <p className="text-xs text-[#526275] mt-1.5 leading-relaxed">
            Allow full-screen call alerts so calls appear in front of everything, even when your phone is locked, like WhatsApp.
          </p>

          <div className="flex gap-2 mt-4">
            <button
              type="button"
              onClick={onDismiss}
              className="ss-btn ss-btn-secondary ss-btn-md flex-1"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={onEnable}
              className="ss-btn ss-btn-primary ss-btn-md flex-1"
            >
              Enable
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

export default FullScreenAlertPrompt;
