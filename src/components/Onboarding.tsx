import React, { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { BookOpen, Sparkles, Users, ArrowRight, Check } from "lucide-react";
import logoImg from "../assets/logo.jpg";
import { navigateToLegalRoute } from "../legal/legalRoutes";

interface OnboardingProps {
  onFinish: () => void;
}

export default function Onboarding({ onFinish }: OnboardingProps) {
  const [currentStep, setCurrentStep] = useState(0);

  const steps = [
    {
      title: "Learn any skill.",
      description: "Access an elite directory of experts ready to share their crafts. Acquire real-world knowledge from language fluency to advanced system design.",
      icon: <BookOpen className="w-12 h-12 text-[#15202E]" />,
      colorClass: "from-[#235287]/10 to-transparent",
      accentBorder: "border-[#E2E8F0]",
      illustration: (
        <div className="relative w-48 h-48 flex items-center justify-center">
          <div className="absolute inset-0 bg-[#1B4370]/10 rounded-full blur-2xl animate-pulse-slow"></div>
          {/* Orbit */}
          <motion.div
            animate={{ rotate: 360 }}
            transition={{ duration: 15, repeat: Infinity, ease: "linear" }}
            className="absolute w-40 h-40 border border-dashed border-[#CBD5E1] rounded-full flex items-center justify-center"
          >
            <div className="absolute -top-1.5 w-3 h-3 rounded-full bg-[#1B4370] shadow-sm"></div>
            <div className="absolute -bottom-1.5 w-3 h-3 rounded-full bg-[#A88348]"></div>
          </motion.div>
          
          <motion.div
            animate={{ rotate: -360 }}
            transition={{ duration: 10, repeat: Infinity, ease: "linear" }}
            className="absolute w-28 h-28 border border-[#E2E8F0] rounded-full"
          >
            <div className="absolute top-1/2 -right-1 w-2.5 h-2.5 rounded-full bg-[#1B4370] shadow-sm"></div>
          </motion.div>

          <div className="w-20 h-20 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl flex items-center justify-center shadow-[0_8px_24px_rgba(27,67,112,0.12)] z-10">
            <BookOpen className="w-9 h-9 text-[#15202E]" strokeWidth={1.75} />
          </div>
        </div>
      )
    },
    {
      title: "Teach your skills.",
      description: "Share your passion, build your global reputation, and establish credentials. Pay it forward and help others achieve their true potential.",
      icon: <Sparkles className="w-12 h-12 text-[#A88348]" />,
      colorClass: "from-[#A88348]/12 to-transparent",
      accentBorder: "border-[#E2E8F0]",
      illustration: (
        <div className="relative w-48 h-48 flex items-center justify-center">
          <div className="absolute inset-0 bg-[#A88348]/12 rounded-full blur-2xl animate-pulse-slow"></div>
          {/* Radial radiant bars representing broadcasting */}
          {[0, 45, 90, 135, 180, 225, 270, 315].map((angle, idx) => (
            <motion.div
              key={idx}
              initial={{ scale: 0.6, opacity: 0.2 }}
              animate={{ scale: [0.6, 1.1, 0.6], opacity: [0.2, 0.75, 0.2] }}
              transition={{ duration: 3, repeat: Infinity, delay: idx * 0.2, ease: "easeInOut" }}
              className="absolute w-1 h-12 bg-gradient-to-t from-[#A88348] to-transparent origin-bottom"
              style={{ transform: `rotate(${angle}deg) translateY(-24px)` }}
            />
          ))}

          <div className="w-20 h-20 bg-[#F7F9FC] border border-[#E2E8F0] rounded-2xl flex items-center justify-center shadow-[0_8px_24px_rgba(168,131,72,0.14)] z-10">
            <Sparkles className="w-9 h-9 text-[#8C6D3A]" strokeWidth={1.75} />
          </div>
        </div>
      )
    },
    {
      title: "Grow together.",
      description: "A pure community powered by clean, direct peer-to-peer knowledge trades. No paywalls, just real people accelerating together.",
      icon: <Users className="w-12 h-12 text-[#15202E]" />,
      colorClass: "from-[#235287]/12 to-transparent",
      accentBorder: "border-[#E2E8F0]",
      illustration: (
        <div className="relative w-48 h-48 flex items-center justify-center">
          <div className="absolute inset-0 bg-[#1B4370]/12 rounded-full blur-2xl animate-pulse-slow"></div>
          {/* Dual spinning loop */}
          <motion.div
            animate={{ rotate: 360 }}
            transition={{ duration: 6, repeat: Infinity, ease: "linear" }}
            className="absolute w-36 h-36 border-2 border-t-[#15202E] border-r-[#15202E] border-b-[#E2E8F0] border-l-transparent rounded-full"
          />
          <motion.div
            animate={{ rotate: -360 }}
            transition={{ duration: 8, repeat: Infinity, ease: "linear" }}
            className="absolute w-28 h-28 border border-t-[#A88348] border-l-[#15202E] border-b-transparent border-r-transparent rounded-full opacity-60"
          />

          <div className="w-20 h-20 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl flex items-center justify-center shadow-[0_8px_24px_rgba(79,93,70,0.14)] z-10">
            <Users className="w-9 h-9 text-[#15202E]" strokeWidth={1.75} />
          </div>
        </div>
      )
    }
  ];

  const handleNext = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep((prev) => prev + 1);
    } else {
      onFinish();
    }
  };

  const handleSkip = () => {
    onFinish();
  };

  return (
    <div 
      className="flex flex-col h-full w-full flex-1 bg-[#F7F9FC] text-[#15202E] select-none relative overflow-y-auto overscroll-y-contain mobile-scroll font-sans touch-pan-y"
      style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
    >
      {/* Dynamic Background Tint */}
      <div className={`absolute top-0 inset-x-0 h-96 bg-gradient-to-b ${steps[currentStep].colorClass} blur-[100px] transition-all duration-1000`} />

      {/* Header with Skip button */}
      <div className="flex justify-between items-center px-6 py-5 z-10">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 border border-[#E2E8F0] rounded-lg overflow-hidden shadow-2xs bg-[#FFFFFF]">
            <img src={logoImg} alt="SwapSkill Logo" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
          </div>
          <span className="font-display font-bold text-base tracking-[-0.02em] text-[#15202E] flex items-center gap-1">
            SwapSkill <span className="text-[#A88348] text-xs">✦</span>
          </span>
        </div>
        
        {currentStep < steps.length - 1 && (
          <button
            id="onboarding-skip-btn"
            onClick={handleSkip}
            className="ss-btn ss-btn-tertiary ss-btn-md text-xs uppercase tracking-wider"
          >
            Skip
          </button>
        )}
      </div>

      {/* Main Content Carousel */}
      <div className="flex-1 flex flex-col justify-center px-8 z-10 max-w-md mx-auto w-full">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentStep}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.35 }}
            className="flex flex-col items-center text-center"
          >
            {/* Visual Illustration Container */}
            <div className={`mb-10 p-6 rounded-[36px] border ${steps[currentStep].accentBorder} bg-[#FFFFFF]/90 backdrop-blur-md shadow-[0_12px_32px_-8px_rgba(27,67,112,0.08)]`}>
              {steps[currentStep].illustration}
            </div>

            {/* Typography */}
            <h2 className="text-3xl font-display font-bold tracking-[-0.025em] text-[#15202E] mb-3.5">
              {steps[currentStep].title}
            </h2>
            <p className="text-[#526275] text-[14px] leading-relaxed max-w-sm font-sans">
              {steps[currentStep].description}
            </p>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Footer Controls */}
      <div className="px-8 py-8 z-10 max-w-md mx-auto w-full flex flex-col gap-6">
        {/* Step Indicator Bullets */}
        <div className="flex justify-center gap-2">
          {steps.map((_, idx) => (
            <button
              id={`onboarding-indicator-${idx}`}
              key={idx}
              onClick={() => setCurrentStep(idx)}
              aria-label={`Go to step ${idx + 1}`}
              className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer ${
                currentStep === idx ? "w-6 bg-[#1B4370]" : "w-1.5 bg-[#CBD5E1] hover:bg-[#7B8A9C]"
              }`}
            />
          ))}
        </div>

        {/* Action Button */}
        <button
          id="onboarding-action-btn"
          onClick={handleNext}
          className="w-full ss-btn ss-btn-primary ss-btn-lg !h-13 !min-h-[48px] !rounded-2xl group shadow-[0_8px_20px_-4px_rgba(27,67,112,0.28)]"
        >
          {currentStep === steps.length - 1 ? (
            <span className="flex items-center gap-2 text-sm font-semibold">
              Get Started <Check className="w-4.5 h-4.5 stroke-[2.5]" />
            </span>
          ) : (
            <span className="flex items-center gap-2 text-sm font-semibold">
              Next <ArrowRight className="w-4.5 h-4.5 stroke-[2.5] group-hover:translate-x-1 transition-transform" />
            </span>
          )}
        </button>

        <nav
          aria-label="Legal policies"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11.5px] text-[#526275]"
        >
          <a
            href="/privacy"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigateToLegalRoute("/privacy");
            }}
            className="hover:text-[#1B4370] hover:underline"
          >
            Privacy Policy
          </a>
          <span aria-hidden="true">·</span>
          <a
            href="/terms"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigateToLegalRoute("/terms");
            }}
            className="hover:text-[#1B4370] hover:underline"
          >
            Terms of Service
          </a>
          <span aria-hidden="true">·</span>
          <a
            href="/legal"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigateToLegalRoute("/legal");
            }}
            className="hover:text-[#1B4370] hover:underline"
          >
            Legal Center
          </a>
        </nav>
      </div>
    </div>
  );
}
