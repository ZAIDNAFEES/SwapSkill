import React, { useEffect } from "react";
import { motion } from "motion/react";
import logoImg from "../assets/logo.jpg";
import { useApp } from "../context/AppContext";

interface SplashScreenProps {
  onFinish: () => void;
}

export default function SplashScreen({ onFinish }: SplashScreenProps) {
  const { loadingAuth, currentUserProfile } = useApp();
  const onFinishRef = React.useRef(onFinish);

  useEffect(() => {
    onFinishRef.current = onFinish;
  }, [onFinish]);

  // Complete immediately once cached profile is ready or auth finishes resolving (no artificial wait)
  useEffect(() => {
    if (currentUserProfile || !loadingAuth) {
      onFinishRef.current();
    }
  }, [loadingAuth, currentUserProfile]);

  // Safety guard in case auth resolution stalls
  useEffect(() => {
    const maxTimer = setTimeout(() => {
      onFinishRef.current();
    }, 3000);
    return () => clearTimeout(maxTimer);
  }, []);

  return (
    <motion.div
      initial={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="flex flex-col items-center justify-center min-h-[100dvh] swapskill-ambient-canvas text-[#15202E] select-none relative overflow-hidden font-sans"
    >
      <div className="flex flex-col items-center max-w-xs px-6 text-center z-10">
        {/* SwapSkill Mark */}
        <motion.div
          initial={{ scale: 0.96, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="w-16 h-16 bg-[#1B4370] border border-[#1B4370] rounded-[20px] p-1 flex items-center justify-center shadow-[0_8px_24px_-8px_rgba(27,67,112,0.22)] overflow-hidden"
        >
          <img
            src={logoImg}
            alt="SwapSkill"
            className="w-full h-full object-cover rounded-[16px]"
            referrerPolicy="no-referrer"
          />
        </motion.div>

        {/* Brand Wordmark */}
        <div className="mt-4 flex flex-col items-center">
          <h1 className="text-[22px] font-display font-bold text-[#15202E] tracking-[-0.028em] leading-tight">
            SwapSkill
          </h1>
          <p className="mt-1 text-[12px] font-medium text-[#526275] tracking-[0.02em]">
            Skill Exchange Network
          </p>
        </div>

        {/* Single-Tone Minimal Progress Bar */}
        <div className="mt-6 w-24 h-[2px] rounded-full bg-[#EBF1F8] overflow-hidden">
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: "220%" }}
            transition={{ duration: 1.15, repeat: Infinity, ease: "easeInOut" }}
            className="w-1/2 h-full rounded-full bg-[#1B4370]"
          />
        </div>
      </div>

      <div className="absolute bottom-8 text-[11.5px] font-medium text-[#7B8A9C] tracking-wide">
        Learn • Teach • Grow
      </div>
    </motion.div>
  );
}
