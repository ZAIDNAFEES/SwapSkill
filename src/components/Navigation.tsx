import React from "react";
import { Home, Search, MessageSquare, Calendar, User } from "lucide-react";
import { motion } from "motion/react";

export type TabType = "home" | "search" | "messages" | "sessions" | "battles" | "profile";

interface NavigationProps {
  activeTab: TabType;
  onChangeTab: (tab: TabType) => void;
  unreadMessagesCount?: number;
  pendingSessionsCount?: number;
}

export default function Navigation({
  activeTab,
  onChangeTab,
  unreadMessagesCount = 0,
  pendingSessionsCount = 0
}: NavigationProps) {
  const navItems = [
    {
      id: "home" as TabType,
      label: "Discover",
      icon: (active: boolean) => (
        <Home className="w-[20px] h-[20px]" strokeWidth={active ? 2.1 : 1.65} />
      ),
      badge: 0
    },
    {
      id: "search" as TabType,
      label: "Explore",
      icon: (active: boolean) => (
        <Search className="w-[20px] h-[20px]" strokeWidth={active ? 2.1 : 1.65} />
      ),
      badge: 0
    },
    {
      id: "messages" as TabType,
      label: "Chats",
      icon: (active: boolean) => (
        <MessageSquare className="w-[20px] h-[20px]" strokeWidth={active ? 2.1 : 1.65} />
      ),
      badge: unreadMessagesCount
    },
    {
      id: "sessions" as TabType,
      label: "Sessions",
      icon: (active: boolean) => (
        <Calendar className="w-[20px] h-[20px]" strokeWidth={active ? 2.1 : 1.65} />
      ),
      badge: pendingSessionsCount
    },
    {
      id: "profile" as TabType,
      label: "Profile",
      icon: (active: boolean) => (
        <User className="w-[20px] h-[20px]" strokeWidth={active ? 2.1 : 1.65} />
      ),
      badge: 0
    }
  ];

  const handleTabClick = (tabId: TabType) => {
    if (typeof window !== "undefined" && "vibrate" in navigator) {
      try {
        navigator.vibrate(6);
      } catch (_) {
        // INTENTIONAL: Haptic vibration is optional and unsupported on some browsers.
      }
    }
    onChangeTab(tabId);
  };

  return (
    <nav
      aria-label="Primary navigation"
      className="w-full bg-[#FFFFFF]/95 backdrop-blur-md border-t border-[#E2E8F0] pt-1 select-none shrink-0 z-40 relative shadow-[0_-4px_20px_-10px_rgba(27,67,112,0.08)]"
      style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 8px)" }}
    >
      <div className="w-full max-w-2xl mx-auto px-2 sm:px-6">
        <div className="h-[54px] grid grid-cols-5 items-center relative w-full">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                id={`luxury-nav-${item.id}`}
                key={item.id}
                type="button"
                onClick={() => handleTabClick(item.id)}
                className="flex flex-col items-center justify-center h-full min-h-[44px] pt-1.5 pb-1 relative cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1B4370] rounded-xl group active:scale-95 transition-transform"
                aria-label={item.label}
                aria-current={isActive ? "page" : undefined}
              >
                {/* Restrained Deep Navy Active Indicator */}
                {isActive && (
                  <motion.div
                    layoutId="luxuryActiveIndicator"
                    transition={{ type: "spring", stiffness: 540, damping: 42 }}
                    className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-[2.5px] bg-[#235287] rounded-full"
                  />
                )}

                {/* Icon & Badge */}
                <div className={`relative flex items-center justify-center w-11 h-7 rounded-xl transition-colors duration-150 ${isActive ? "bg-[#EBF1F8]" : "group-hover:bg-[#F7F9FC]"}`}>
                  <div
                    className={`relative z-10 transition-colors duration-150 flex items-center justify-center ${
                      isActive ? "text-[#235287]" : "text-[#526275] group-hover:text-[#15202E]"
                    }`}
                  >
                    {item.icon(isActive)}

                    {item.badge > 0 && (
                      <span
                        className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full text-[10.5px] font-bold tabular-nums leading-none flex items-center justify-center ring-[1.5px] ring-white ${
                          item.id === "sessions" ? "bg-[#1B4370] text-white" : "bg-[#F43F5E] text-white"
                        }`}
                      >
                        {item.badge > 99 ? "99+" : item.badge}
                      </span>
                    )}
                  </div>
                </div>

                {/* Label */}
                <span
                  className={`text-[11.5px] leading-tight tracking-[-0.008em] mt-1 transition-colors duration-150 whitespace-nowrap ${
                    isActive
                      ? "text-[#15202E] font-semibold"
                      : "text-[#526275] font-medium group-hover:text-[#15202E]"
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
