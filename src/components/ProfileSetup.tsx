import React, { useEffect, useRef, useState } from "react";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { db, auth } from "../firebase";
import { Country } from "../data/countries";
import { WORLD_LANGUAGES } from "../data/languages";
import CountryPicker from "./CountryPicker";
import SearchablePickerModal from "./SearchablePickerModal";
import {
  Camera,
  Plus,
  X,
  Search,
  ArrowRight,
  ArrowLeft,
  Check,
  ChevronDown,
  Loader2,
  AlertCircle,
} from "lucide-react";
import { DEFAULT_AVATAR } from "../types";
import { useApp } from "../context/AppContext";
import { ImageCropModal } from "./ImageCropModal";
import { optimizeImage, applyCloudinaryAutoOptimization } from "../utils/imageCompressor";
import { uploadImageToCloudinary } from "../utils/cloudinary";

interface ProfileSetupProps {
  userId: string;
  email: string;
  onComplete: () => void;
}

const PREMIUM_AVATARS = [
  DEFAULT_AVATAR,
  "/avatars/ivory-sculpture.jpg",
  "/avatars/obsidian-gold.jpg",
  "/avatars/sage-botanical.jpg",
  "/avatars/terracotta-dusk.jpg",
];

const TIMEZONES = [
  "UTC (GMT +00:00)",
  "EST (GMT -05:00) Eastern Time",
  "CST (GMT -06:00) Central Time",
  "MST (GMT -07:00) Mountain Time",
  "PST (GMT -08:00) Pacific Time",
  "CET (GMT +01:00) Central European Time",
  "EET (GMT +02:00) Eastern European Time",
  "IST (GMT +05:30) Indian Standard Time",
  "JST (GMT +09:00) Japan Standard Time",
  "AEST (GMT +10:00) Australian Eastern Time",
  "NZST (GMT +12:00) New Zealand Standard Time"
];

const AVAILABILITY_OPTIONS = [
  "Flexible",
  "Weekends Only",
  "Weekdays Evenings",
  "Mornings Only",
  "Highly Active (Everyday)"
];

export default function ProfileSetup({ userId, email, onComplete }: ProfileSetupProps) {
  const { currentUserProfile, updateProfile } = useApp();

  const [fullName, setFullName] = useState(currentUserProfile?.fullName || "");
  const [username, setUsername] = useState(currentUserProfile?.username || "");
  const [countryCode, setCountryCode] = useState(currentUserProfile?.countryCode || "");
  const [countryName, setCountryName] = useState(currentUserProfile?.country || "");
  const [city, setCity] = useState(currentUserProfile?.city || "");
  const [bio, setBio] = useState(currentUserProfile?.bio || "");
  const [availability, setAvailability] = useState(currentUserProfile?.availability || "Flexible");
  const [timezone, setTimezone] = useState(currentUserProfile?.timezone || "UTC (GMT +00:00)");
  const [photoUrl, setPhotoUrl] = useState(currentUserProfile?.photoUrl || PREMIUM_AVATARS[0]);

  // Photo upload states
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setError("Please select a valid image file (JPEG, PNG, WebP).");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setCropImageSrc(reader.result as string);
      setCropModalOpen(true);
    };
    reader.onerror = () => {
      setError("Failed to read image file. Please try again.");
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const handleConfirmCroppedAvatar = async (croppedBlob: Blob) => {
    setUploading(true);
    setUploadProgress(5);
    setError("");

    try {
      // Upload via unified production Cloudinary service
      // CRITICAL: When Cloudinary is configured, fails fast with clear error rather than storing large Base64 into Firestore
      const imageUrl = await uploadImageToCloudinary(croppedBlob, {
        type: "profile",
        fileName: `profile_photo_${userId}.jpg`,
        folder: "swap_skill_profiles",
        onProgress: (progress) => {
          setUploadProgress(progress);
        }
      });

      setPhotoUrl(imageUrl);
      setUploadProgress(100);
      setCropModalOpen(false);
      setCropImageSrc(null);
    } catch (err: any) {
      console.error("Error uploading profile image:", err);
      setError("Failed to upload profile image: " + (err.message || "Unknown error"));
    } finally {
      setUploading(false);
    }
  };

  // Tags arrays state
  const [languages, setLanguages] = useState<string[]>(currentUserProfile?.languages || ["English"]);
  const [currentLanguage, setCurrentLanguage] = useState("");
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);

  const [skillsToTeach, setSkillsToTeach] = useState<string[]>(currentUserProfile?.skillsToTeach || []);
  const [currentSkillTeach, setCurrentSkillTeach] = useState("");

  const [skillsToLearn, setSkillsToLearn] = useState<string[]>(currentUserProfile?.skillsToLearn || []);
  const [currentSkillLearn, setCurrentSkillLearn] = useState("");

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const errorBannerRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const scrollToTop = () => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  useEffect(() => {
    if (error && errorBannerRef.current) {
      requestAnimationFrame(() => {
        errorBannerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  }, [error]);

  // Helper additions
  const addLanguage = () => {
    if (currentLanguage.trim() && !languages.includes(currentLanguage.trim())) {
      setLanguages([...languages, currentLanguage.trim()]);
      setCurrentLanguage("");
    }
  };

  const removeLanguage = (lang: string) => {
    setLanguages(languages.filter((l) => l !== lang));
  };

  const toggleLanguageFromList = (lang: string) => {
    setLanguages((prev) => {
      const exists = prev.some((l) => l.toLowerCase() === lang.toLowerCase());
      if (exists) {
        return prev.filter((l) => l.toLowerCase() !== lang.toLowerCase());
      }
      return [...prev, lang];
    });
  };

  const addSkillTeach = () => {
    if (currentSkillTeach.trim() && !skillsToTeach.includes(currentSkillTeach.trim())) {
      setSkillsToTeach([...skillsToTeach, currentSkillTeach.trim()]);
      setCurrentSkillTeach("");
    }
  };

  const removeSkillTeach = (skill: string) => {
    setSkillsToTeach(skillsToTeach.filter((s) => s !== skill));
  };

  const addSkillLearn = () => {
    if (currentSkillLearn.trim() && !skillsToLearn.includes(currentSkillLearn.trim())) {
      setSkillsToLearn([...skillsToLearn, currentSkillLearn.trim()]);
      setCurrentSkillLearn("");
    }
  };

  const removeSkillLearn = (skill: string) => {
    setSkillsToLearn(skillsToLearn.filter((s) => s !== skill));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    // 4. Required fields validations with specific field messages
    if (!fullName || typeof fullName !== "string" || !fullName.trim()) {
      setError("Please enter your full name.");
      return;
    }
    if (fullName.length > 100) {
      setError("Full name cannot be longer than 100 characters.");
      return;
    }

    const sanitizedUsername = username.trim().toLowerCase().replace(/\s+/g, "");
    if (!sanitizedUsername || typeof sanitizedUsername !== "string") {
      setError("Please choose a username.");
      return;
    }
    if (sanitizedUsername.length > 30) {
      setError("Username cannot be longer than 30 characters.");
      return;
    }

    if (!countryName || typeof countryName !== "string" || !countryName.trim()) {
      setError("Please select your country.");
      return;
    }

    if (!city || typeof city !== "string" || !city.trim()) {
      setError("Please enter your city.");
      return;
    }

    if (!bio || typeof bio !== "string" || !bio.trim()) {
      setError("Please add a short bio to introduce yourself.");
      return;
    }
    if (bio.length > 500) {
      setError("Short bio cannot be longer than 500 characters.");
      return;
    }

    if (!skillsToTeach || !Array.isArray(skillsToTeach) || skillsToTeach.length === 0) {
      setError("Please add at least one skill you can teach.");
      return;
    }

    if (!skillsToLearn || !Array.isArray(skillsToLearn) || skillsToLearn.length === 0) {
      setError("Please add at least one skill you want to learn.");
      return;
    }

    setLoading(true);

    try {
      // 3. Ensure authentication is ready
      let activeUser = auth.currentUser;
      if (!activeUser) {
        console.log("auth.currentUser is null. Waiting for auth state change...");
        try {
          await new Promise<void>((resolve, reject) => {
            const unsubscribe = auth.onAuthStateChanged((user) => {
              unsubscribe();
              if (user) {
                activeUser = user;
                resolve();
              } else {
                reject(new Error("No authenticated user found."));
              }
            });
            setTimeout(() => {
              unsubscribe();
              reject(new Error("Authentication timeout. Please sign in again."));
            }, 4000);
          });
        } catch (authErr: any) {
          console.error("Auth state loading failed:", authErr);
          setError(`Authentication error: ${authErr.message || authErr}`);
          setLoading(false);
          return;
        }
      }

      const finalUserId = activeUser?.uid || userId;
      if (!finalUserId) {
        setError("User ID could not be determined. Please re-authenticate.");
        setLoading(false);
        return;
      }

      // Save profile setup to Firestore
      const userDocRef = doc(db, "users", finalUserId);
      
      // 1. Avatar upload fallback - photoUrl is guaranteed
      const finalPhotoUrl = photoUrl || currentUserProfile?.photoUrl || PREMIUM_AVATARS[0];

      const existingSnap = await getDoc(userDocRef);
      const isExistingProfile = existingSnap.exists();
      const resolvedEmail = (activeUser?.email || email || "").trim();
      const rawProfileData: Record<string, any> = {
        uid: finalUserId,
        fullName: fullName.trim(),
        username: sanitizedUsername,
        country: countryName,
        countryCode: countryCode || "",
        city: city.trim(),
        languages: languages || ["English"],
        skillsToTeach: skillsToTeach || [],
        skillsToLearn: skillsToLearn || [],
        bio: bio.trim(),
        availability: availability || "Flexible",
        timezone: timezone || "UTC (GMT +00:00)",
        photoUrl: finalPhotoUrl,
      };

      if (!isExistingProfile) {
        rawProfileData.createdAt = new Date();
        rawProfileData.followersCount = 0;
        rawProfileData.followingCount = 0;
        rawProfileData.points = 0;
        rawProfileData.sessionsCount = 0;
        rawProfileData.swapsCompleted = 0;
        rawProfileData.swapCredits = 0;
        rawProfileData.reviewCount = 0;
        rawProfileData.rating = 0;
      }

      // 2. Remove any undefined properties before writing
      const cleanProfileData: any = {};
      Object.entries(rawProfileData).forEach(([key, val]) => {
        if (val !== undefined && val !== null) {
          cleanProfileData[key] = val;
        }
      });

      if (isExistingProfile) {
        await updateDoc(userDocRef, cleanProfileData);
      } else {
        await setDoc(userDocRef, cleanProfileData);
      }

      // Persist email strictly in owner/admin-only private account document
      if (resolvedEmail) {
        await setDoc(
          doc(db, "users", finalUserId, "private", "account"),
          {
            uid: finalUserId,
            email: resolvedEmail,
            updatedAt: new Date(),
          },
          { merge: true }
        ).catch(() => {});
      }

      updateProfile({
        ...(currentUserProfile || {}),
        ...cleanProfileData,
        ...(resolvedEmail ? { email: resolvedEmail } : {}),
      } as any);
      onComplete();
    } catch (err: any) {
      // 5. Catch exact Firebase error
      console.error("EXACT FIREBASE ERROR SAVING PROFILE:", err);
      const firebaseCode = err?.code || "";
      const firebaseMessage = err?.message || "";
      const detailedError = firebaseCode 
        ? `${firebaseCode} (${firebaseMessage})`
        : firebaseMessage || JSON.stringify(err);
      
      setError(`Failed to save profile. Error: ${detailedError}`);
    } finally {
      setLoading(false);
    }
  };

  const handleNextStep = () => {
    setError("");
    if (step === 1) {
      if (!fullName || typeof fullName !== "string" || !fullName.trim()) {
        setError("Please enter your full name to continue.");
        return;
      }
      if (fullName.length > 100) {
        setError("Full name cannot be longer than 100 characters.");
        return;
      }
      const sanitizedUsername = username.trim().toLowerCase().replace(/\s+/g, "");
      if (!sanitizedUsername) {
        setError("Please choose a username to continue.");
        return;
      }
      if (sanitizedUsername.length > 30) {
        setError("Username cannot be longer than 30 characters.");
        return;
      }
      setStep(2);
      scrollToTop();
      return;
    }

    if (step === 2) {
      if (!countryName || typeof countryName !== "string" || !countryName.trim()) {
        setError("Please select your country to continue.");
        return;
      }
      if (!city || typeof city !== "string" || !city.trim()) {
        setError("Please enter your city to continue.");
        return;
      }
      setStep(3);
      scrollToTop();
    }
  };

  const handleBackStep = () => {
    setError("");
    if (step === 2) {
      setStep(1);
      scrollToTop();
    } else if (step === 3) {
      setStep(2);
      scrollToTop();
    }
  };

  const handleWizardFormSubmit = (e: React.FormEvent) => {
    if (step < 3) {
      e.preventDefault();
      handleNextStep();
      return;
    }
    void handleSubmit(e);
  };

  const stepMeta =
    step === 1
      ? {
          tag: "Identity",
          title: "Set up your profile",
          subtitle: "Choose an avatar and enter your name and username.",
        }
      : step === 2
      ? {
          tag: "Location",
          title: "Where are you based?",
          subtitle: "Share your country, city, and languages you speak.",
        }
      : {
          tag: "Skills & Bio",
          title: "What will you swap?",
          subtitle: "Add the skills you teach, skills you want, and a quick intro.",
        };

  return (
    <div
      ref={scrollContainerRef}
      className="h-full w-full flex-1 bg-[#F7F4EE] text-[#0D0D0F] font-sans overflow-y-auto overflow-x-hidden overscroll-y-contain mobile-scroll touch-pan-y"
      style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
    >
      <div
        className="w-full max-w-lg mx-auto px-4 sm:px-6 flex flex-col min-h-full"
        style={{
          paddingTop: "max(calc(env(safe-area-inset-top, 0px) + 22px), 48px)",
          paddingBottom: "max(calc(env(safe-area-inset-bottom, 0px) + 28px), 44px)",
        }}
      >
        <div className="w-full">
          {/* 3-Step Clean Editorial Header */}
          <header className="mb-4 sm:mb-5">
            <div className="flex items-center gap-2 mb-3.5" aria-label={`Step ${step} of 3`}>
              {([1, 2, 3] as const).map((idx) => {
                const isDone = idx < step;
                const isCurrent = idx === step;
                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={idx >= step}
                    onClick={() => {
                      if (idx < step) {
                        setError("");
                        setStep(idx);
                        scrollToTop();
                      }
                    }}
                    aria-label={`Step ${idx}`}
                    className={`h-1.5 flex-1 rounded-full transition-all duration-300 ${
                      isDone
                        ? "bg-[#0D0D0F] cursor-pointer"
                        : isCurrent
                        ? "bg-[#C9A96E] cursor-default"
                        : "bg-[#E5E0D5] cursor-default"
                    }`}
                  />
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[#9A7A42]">
                {stepMeta.tag}
              </span>
              <span className="text-[12px] font-medium text-[#71717A] tabular-nums">
                Step {step} of 3
              </span>
            </div>

            <h1 className="text-[23px] sm:text-[26px] font-bold mt-1 text-[#0D0D0F] tracking-[-0.025em] leading-tight text-balance">
              {stepMeta.title}
            </h1>
            <p className="text-[#71717A] text-[13.5px] mt-1 leading-relaxed">
              {stepMeta.subtitle}
            </p>
          </header>

          <form onSubmit={handleWizardFormSubmit} noValidate className="flex flex-col gap-4 w-full min-w-0">
            {/* STEP 1 OF 3: PHOTO + NAME + USERNAME */}
            {step === 1 && (
              <section className="w-full bg-[#FFFFFF] border border-[#E6E1D6] p-4 sm:p-6 rounded-[24px] shadow-[0_1px_4px_rgba(13,13,15,0.03)] space-y-5 animate-fade-in">
                <div className="flex flex-col items-center text-center gap-3.5">
                  <div className="relative">
                    <img
                      src={photoUrl}
                      alt="Selected Profile Avatar"
                      referrerPolicy="no-referrer"
                      className="w-24 h-24 rounded-full object-cover border border-[#E6E1D6] bg-[#F7F4EE] shadow-xs"
                    />
                    <label
                      htmlFor="onboarding-upload-photo"
                      aria-label="Upload custom profile photo"
                      className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] border-2 border-[#FFFFFF] flex items-center justify-center cursor-pointer transition shadow-sm"
                    >
                      <Camera className="w-3.5 h-3.5" />
                    </label>
                  </div>

                  <div className="flex items-center justify-center">
                    <label
                      htmlFor="onboarding-upload-photo"
                      className="h-9 px-4 rounded-xl bg-[#F7F4EE] hover:bg-[#EFEBE2] border border-[#E2DDD2] text-[#0D0D0F] font-semibold text-[12.5px] inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98] whitespace-nowrap"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#9A7A42]" />
                      <span>{uploading ? `Uploading ${uploadProgress}%` : "Upload from gallery"}</span>
                    </label>
                    <input
                      id="onboarding-upload-photo"
                      type="file"
                      accept="image/*"
                      onChange={handleFileChange}
                      disabled={uploading}
                      className="hidden"
                    />
                  </div>

                  {uploading && (
                    <div className="w-full max-w-[220px] bg-[#EFECE4] rounded-full h-1.5 overflow-hidden">
                      <div
                        className="bg-[#C9A96E] h-full transition-all duration-300"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  )}

                  {/* Aesthetic Studio Avatars */}
                  <div className="w-full pt-1 space-y-2">
                    <p className="text-[12px] font-medium text-[#71717A]">
                      Or choose an avatar
                    </p>
                    <div className="flex items-center justify-center flex-wrap gap-2.5 sm:gap-3">
                      {PREMIUM_AVATARS.map((avatar, idx) => {
                        const selected = photoUrl === avatar;
                        return (
                          <button
                            id={`avatar-choice-${idx}`}
                            key={idx}
                            type="button"
                            onClick={() => setPhotoUrl(avatar)}
                            aria-label={`Select studio avatar ${idx + 1}`}
                            className={`w-11 h-11 rounded-full overflow-hidden cursor-pointer transition-all duration-150 shrink-0 ${
                              selected
                                ? "ring-2 ring-[#C9A96E] ring-offset-2 ring-offset-[#FFFFFF] scale-105"
                                : "border border-[#E6E1D6] opacity-75 hover:opacity-100"
                            }`}
                          >
                            <img
                              src={avatar}
                              alt={`Studio avatar ${idx + 1}`}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-[#F0ECE3] space-y-4">
                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-fullname"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      Full name
                    </label>
                    <input
                      id="setup-fullname"
                      type="text"
                      placeholder="Alex Rivera"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (error) setError("");
                      }}
                      className="w-full min-w-0 h-11 px-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] transition"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-username"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      Username
                    </label>
                    <div className="relative w-full min-w-0">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#71717A] text-[14px] font-medium pointer-events-none">
                        @
                      </span>
                      <input
                        id="setup-username"
                        type="text"
                        placeholder="alexrivera"
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          if (error) setError("");
                        }}
                        className="w-full min-w-0 h-11 pl-8 pr-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] transition"
                        required
                      />
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* STEP 2 OF 3: COUNTRY + CITY + LANGUAGES */}
            {step === 2 && (
              <section className="w-full bg-[#FFFFFF] border border-[#E6E1D6] p-4 sm:p-6 rounded-[24px] shadow-[0_1px_4px_rgba(13,13,15,0.03)] space-y-4 animate-fade-in">
                <div className="space-y-4">
                  <CountryPicker
                    selectedCode={countryCode}
                    onChange={(c) => {
                      setCountryCode(c.code);
                      setCountryName(c.name);
                      if (error) setError("");
                    }}
                    label="Country"
                  />

                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-city"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      City
                    </label>
                    <input
                      id="setup-city"
                      type="text"
                      placeholder="San Francisco"
                      value={city}
                      onChange={(e) => {
                        setCity(e.target.value);
                        if (error) setError("");
                      }}
                      className="w-full min-w-0 h-11 px-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] transition"
                      required
                    />
                  </div>
                </div>

                <div className="pt-4 border-t border-[#F0ECE3] space-y-3 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setup-language-input"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      Languages spoken
                    </label>
                    <button
                      id="setup-browse-languages-btn"
                      type="button"
                      onClick={() => setLanguagePickerOpen(true)}
                      className="h-8 px-2.5 rounded-lg bg-[#F7F4EE] border border-[#E2DDD2] hover:bg-[#EFEBE2] text-[12px] font-semibold text-[#0D0D0F] inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Search className="w-3.5 h-3.5 text-[#9A7A42]" />
                      <span>Browse A–Z</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2 w-full min-w-0">
                    <input
                      id="setup-language-input"
                      type="text"
                      placeholder="Add a language..."
                      value={currentLanguage}
                      onChange={(e) => setCurrentLanguage(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addLanguage();
                        }
                      }}
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] transition"
                    />
                    <button
                      id="setup-add-language"
                      type="button"
                      onClick={addLanguage}
                      className="h-11 px-3.5 sm:px-4 bg-[#0D0D0F] hover:bg-[#1C1C20] rounded-xl inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold transition text-[#F7F4EE] cursor-pointer shrink-0 whitespace-nowrap active:scale-[0.97]"
                    >
                      <Plus className="w-4 h-4 text-[#C9A96E]" />
                      <span>Add</span>
                    </button>
                  </div>

                  {languages.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {languages.map((lang) => (
                        <span
                          key={lang}
                          className="px-2.5 py-1.5 bg-[#F7F4EE] border border-[#E2DDD2] text-[12.5px] font-medium text-[#0D0D0F] rounded-lg inline-flex items-center gap-1.5 max-w-full"
                        >
                          <span className="truncate">{lang}</span>
                          <button
                            id={`remove-language-${lang}`}
                            type="button"
                            onClick={() => removeLanguage(lang)}
                            aria-label={`Remove ${lang}`}
                            className="text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12px] text-[#71717A]">
                      No languages added yet.
                    </p>
                  )}
                </div>
              </section>
            )}

            {/* STEP 3 OF 3: SKILLS + BIO + AVAILABILITY */}
            {step === 3 && (
              <section className="w-full bg-[#FFFFFF] border border-[#E6E1D6] p-4 sm:p-6 rounded-[24px] shadow-[0_1px_4px_rgba(13,13,15,0.03)] space-y-4 animate-fade-in">
                {/* Skills I Teach */}
                <div className="space-y-2.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setup-teach-input"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      Skills you can teach
                    </label>
                    <span className="text-[11.5px] text-[#71717A] tabular-nums">
                      {skillsToTeach.length > 0 ? `${skillsToTeach.length} added` : "Required"}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 w-full min-w-0">
                    <input
                      id="setup-teach-input"
                      type="text"
                      placeholder="e.g. Python, Figma, Piano"
                      value={currentSkillTeach}
                      onChange={(e) => setCurrentSkillTeach(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addSkillTeach();
                          if (error) setError("");
                        }
                      }}
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] transition"
                    />
                    <button
                      id="setup-add-teach"
                      type="button"
                      onClick={() => {
                        addSkillTeach();
                        if (error) setError("");
                      }}
                      className="h-11 px-3.5 sm:px-4 bg-[#0D0D0F] hover:bg-[#1C1C20] rounded-xl inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold transition text-[#F7F4EE] cursor-pointer shrink-0 whitespace-nowrap active:scale-[0.97]"
                    >
                      <Plus className="w-4 h-4 text-[#C9A96E]" />
                      <span>Add</span>
                    </button>
                  </div>

                  {skillsToTeach.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {skillsToTeach.map((skill) => (
                        <span
                          key={skill}
                          className="px-2.5 py-1.5 bg-[#FAF6ED] border border-[#E5D8BC] text-[12.5px] font-medium text-[#0D0D0F] rounded-lg inline-flex items-center gap-1.5 max-w-full"
                        >
                          <Check className="w-3 h-3 text-[#9A7A42] shrink-0" strokeWidth={2.5} />
                          <span className="truncate">{skill}</span>
                          <button
                            id={`remove-teach-${skill}`}
                            type="button"
                            onClick={() => removeSkillTeach(skill)}
                            aria-label={`Remove ${skill}`}
                            className="text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Skills I Want To Learn */}
                <div className="pt-4 border-t border-[#F0ECE3] space-y-2.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setup-learn-input"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      Skills you want to learn
                    </label>
                    <span className="text-[11.5px] text-[#71717A] tabular-nums">
                      {skillsToLearn.length > 0 ? `${skillsToLearn.length} added` : "Required"}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 w-full min-w-0">
                    <input
                      id="setup-learn-input"
                      type="text"
                      placeholder="e.g. Spanish, Guitar, React"
                      value={currentSkillLearn}
                      onChange={(e) => setCurrentSkillLearn(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addSkillLearn();
                          if (error) setError("");
                        }
                      }}
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] transition"
                    />
                    <button
                      id="setup-add-learn"
                      type="button"
                      onClick={() => {
                        addSkillLearn();
                        if (error) setError("");
                      }}
                      className="h-11 px-3.5 sm:px-4 bg-[#0D0D0F] hover:bg-[#1C1C20] rounded-xl inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold transition text-[#F7F4EE] cursor-pointer shrink-0 whitespace-nowrap active:scale-[0.97]"
                    >
                      <Plus className="w-4 h-4 text-[#C9A96E]" />
                      <span>Add</span>
                    </button>
                  </div>

                  {skillsToLearn.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {skillsToLearn.map((skill) => (
                        <span
                          key={skill}
                          className="px-2.5 py-1.5 bg-[#F7F4EE] border border-[#E2DDD2] text-[12.5px] font-medium text-[#0D0D0F] rounded-lg inline-flex items-center gap-1.5 max-w-full"
                        >
                          <span className="truncate">{skill}</span>
                          <button
                            id={`remove-learn-${skill}`}
                            type="button"
                            onClick={() => removeSkillLearn(skill)}
                            aria-label={`Remove ${skill}`}
                            className="text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Short Bio & Availability */}
                <div className="pt-4 border-t border-[#F0ECE3] space-y-4 min-w-0">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="setup-bio"
                        className="text-[12px] font-medium text-[#52525B]"
                      >
                        Short bio
                      </label>
                      <span className="text-[11.5px] text-[#71717A] tabular-nums">
                        {bio.length}/250
                      </span>
                    </div>
                    <textarea
                      id="setup-bio"
                      rows={3}
                      maxLength={250}
                      placeholder="Share a quick intro, your background, and what you're excited to learn..."
                      value={bio}
                      onChange={(e) => {
                        setBio(e.target.value);
                        if (error) setError("");
                      }}
                      className="w-full min-w-0 p-3.5 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] placeholder-[#A1A1AA] resize-none leading-relaxed transition"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-availability"
                      className="text-[12px] font-medium text-[#52525B]"
                    >
                      Availability
                    </label>
                    <div className="relative w-full min-w-0">
                      <select
                        id="setup-availability"
                        value={availability}
                        onChange={(e) => setAvailability(e.target.value)}
                        className="w-full min-w-0 h-11 pl-3.5 pr-10 bg-[#F7F4EE] focus:bg-[#FFFFFF] border border-[#E8E4DB] focus:border-[#0D0D0F] rounded-xl text-[14px] focus:outline-none text-[#0D0D0F] cursor-pointer appearance-none transition"
                      >
                        {AVAILABILITY_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-[#71717A] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>
                </div>
              </section>
            )}

            {error && (
              <div
                ref={errorBannerRef}
                role="alert"
                className="w-full p-3.5 bg-[#FEF2F2] border border-[#FECACA] rounded-xl text-[13px] font-medium text-[#991B1B] flex items-start gap-2.5 leading-snug"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            )}

            {/* Step Navigation Footer */}
            <div className="flex items-center gap-3 pt-1 w-full">
              {step > 1 && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleBackStep}
                  className="h-12 px-4 sm:px-5 rounded-xl bg-[#FFFFFF] hover:bg-[#FAF8F4] border border-[#DCD6C8] text-[#0D0D0F] text-[14px] font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98] shrink-0 whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4 text-[#71717A]" />
                  <span>Back</span>
                </button>
              )}

              {step < 3 ? (
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleNextStep}
                  className="flex-1 min-w-0 h-12 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] disabled:opacity-60 text-[#F7F4EE] text-[14.5px] font-semibold inline-flex items-center justify-center gap-2 shadow-[0_2px_10px_rgba(13,13,15,0.12)] transition cursor-pointer active:scale-[0.99] whitespace-nowrap"
                >
                  <span>Continue</span>
                  <ArrowRight className="w-4 h-4 text-[#C9A96E]" />
                </button>
              ) : (
                <button
                  id="setup-submit-btn"
                  type="submit"
                  disabled={loading || uploading}
                  className="flex-1 min-w-0 h-12 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] disabled:opacity-60 text-[#F7F4EE] text-[14.5px] font-semibold inline-flex items-center justify-center gap-2 shadow-[0_2px_10px_rgba(13,13,15,0.12)] transition cursor-pointer active:scale-[0.99] whitespace-nowrap"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />
                      <span>Creating Profile...</span>
                    </>
                  ) : (
                    <>
                      <span>Complete Profile Setup</span>
                      <Check className="w-4 h-4 text-[#C9A96E]" strokeWidth={2.5} />
                    </>
                  )}
                </button>
              )}
            </div>
          </form>
        </div>
      </div>

      {/* Profile Avatar Crop Modal */}
      <ImageCropModal
        isOpen={cropModalOpen}
        imageSrc={cropImageSrc}
        cropType="profile"
        isProcessing={uploading}
        onClose={() => {
          if (!uploading) {
            setCropModalOpen(false);
            setCropImageSrc(null);
          }
        }}
        onConfirm={handleConfirmCroppedAvatar}
      />

      {/* A-Z Searchable Language Picker Modal */}
      <SearchablePickerModal
        isOpen={languagePickerOpen}
        onClose={() => setLanguagePickerOpen(false)}
        title="Select Languages Spoken"
        searchPlaceholder="Search language A–Z (e.g. Hindi, English, Spanish)..."
        options={WORLD_LANGUAGES.map((l) => ({ value: l, label: l }))}
        selectedValues={languages}
        multiSelect
        onToggleMulti={toggleLanguageFromList}
      />
    </div>
  );
}
