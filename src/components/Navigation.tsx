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
      icon: <Home className="w-[19px] h-[19px]" strokeWidth={1.8} />,
      badge: 0
    },
    {
      id: "search" as TabType,
      label: "Explore",
      icon: <Search className="w-[19px] h-[19px]" strokeWidth={1.8} />,
      badge: 0
    },
    {
      id: "messages" as TabType,
      label: "Chats",
      icon: <MessageSquare className="w-[19px] h-[19px]" strokeWidth={1.8} />,
      badge: unreadMessagesCount
    },
    {
      id: "sessions" as TabType,
      label: "Sessions",
      icon: <Calendar className="w-[19px] h-[19px]" strokeWidth={1.8} />,
      badge: pendingSessionsCount
    },
    {
      id: "profile" as TabType,
      label: "Profile",
      icon: <User className="w-[19px] h-[19px]" strokeWidth={1.8} />,
      badge: 0
    }
  ];

  const handleTabClick = (tabId: TabType) => {
    if (typeof window !== "undefined" && "vibrate" in navigator) {
      try {
        navigator.vibrate(6);
      } catch (_) {}
    }
    onChangeTab(tabId);
  };

  return (
    <nav 
      className="w-full bg-[#FFFFFF]/95 backdrop-blur-md border-t border-[#E8E4DB] pt-1.5 select-none shadow-[0_-2px_12px_rgba(13,13,15,0.03)] shrink-0 z-40 relative"
      style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)" }}
    >
      <div className="w-full max-w-full px-2 sm:px-6">
        <div className="h-[52px] flex items-center justify-around relative w-full">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                id={`luxury-nav-${item.id}`}
                key={item.id}
                onClick={() => handleTabClick(item.id)}
                className="flex-1 flex flex-col items-center justify-center h-full min-h-[44px] pt-1 relative cursor-pointer focus:outline-none group pb-1 active:scale-95 transition-transform"
                aria-label={item.label}
              >
                {/* Active Indicator Bar cleanly anchored to top edge of tab */}
                {isActive && (
                  <motion.div
                    layoutId="luxuryActiveIndicator"
                    transition={{ type: "spring", stiffness: 500, damping: 40 }}
                    className="absolute top-0 left-1/2 -translate-x-1/2 w-7 h-[2.5px] bg-[#C9A96E] rounded-full"
                  />
                )}

                {/* Icon & Badge */}
                <div className="relative flex items-center justify-center w-10 h-6 mb-0.5">
                  <div className={`relative z-10 transition-colors duration-200 flex items-center justify-center ${
                    isActive ? "text-[#0D0D0F]" : "text-[#71717A] group-hover:text-[#0D0D0F]"
                  }`}>
                    {item.icon}

                    {/* Notification Badge */}
                    {item.badge > 0 && (
                      <span className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-bold tabular-nums leading-none flex items-center justify-center shadow-xs ${
                        item.id === "sessions"
                          ? "bg-[#EF4444] text-white ring-[1.5px] ring-white"
                          : "bg-[#C9A96E] text-[#0D0D0F] ring-[1.5px] ring-white"
                      }`}>
                        {item.badge > 99 ? "99+" : item.badge}
                      </span>
                    )}
                  </div>
                </div>

                {/* Label Text */}
                <span className={`text-[10px] tracking-tight transition-all duration-200 ${
                  isActive ? "text-[#0D0D0F] font-semibold" : "text-[#71717A] font-normal group-hover:text-[#0D0D0F]"
                }`}>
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
