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
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { DEFAULT_AVATAR } from "../types";
import { useApp } from "../context/AppContext";
import { ImageCropModal } from "./ImageCropModal";
import { optimizeImage, applyCloudinaryAutoOptimization } from "../utils/imageCompressor";
import { uploadImageToCloudinary } from "../utils/cloudinary";
import { safeLocalStorage } from "../utils/safeStorage";
import {
  checkUsernameAvailability,
  getPendingGoogleUsernameStorageKey,
  normalizeUsername,
  validateUsernameFormat,
} from "../utils/passwordAndUsername";
import { clearPendingAge18Confirmation, peekPendingAge18Confirmation } from "../utils/ageConfirmation";
import { logWarn } from "../utils/logger";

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
  const [username, setUsername] = useState(() => {
    const existing = normalizeUsername(currentUserProfile?.username || "");
    if (existing) return existing;
    return normalizeUsername(safeLocalStorage.getItem(getPendingGoogleUsernameStorageKey(userId)) || "");
  });
  const [usernameStatus, setUsernameStatus] = useState<
    "idle" | "checking" | "available" | "unavailable"
  >("idle");
  const [usernameFeedback, setUsernameFeedback] = useState("");
  const usernameCheckSeqRef = useRef(0);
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

  // Recover pending username selected during Google OAuth setup if localStorage was cleared
  useEffect(() => {
    if (username || !userId) return;
    let active = true;
    void getDoc(doc(db, "users", userId, "private", "account"))
      .then((privSnap) => {
        if (!active || !privSnap.exists()) return;
        const pending = normalizeUsername(privSnap.data()?.pendingUsername || "");
        if (pending) {
          setUsername((prev) => prev || pending);
        }
      })
      .catch((err) => {
        logWarn("profileSetup.pendingUsername.read", err);
      });
    return () => {
      active = false;
    };
  }, [userId, username]);

  // Live debounced username uniqueness check in Step 1
  useEffect(() => {
    if (step !== 1) return;
    const normalized = normalizeUsername(username);
    if (!normalized) {
      setUsernameStatus("idle");
      setUsernameFeedback("");
      return;
    }

    const format = validateUsernameFormat(normalized);
    if (!format.valid) {
      setUsernameStatus("unavailable");
      setUsernameFeedback(format.error || "Invalid username format.");
      return;
    }

    const seq = ++usernameCheckSeqRef.current;
    setUsernameStatus("checking");
    setUsernameFeedback("Checking availability...");

    const timer = window.setTimeout(() => {
      void checkUsernameAvailability(format.normalized, auth.currentUser?.uid || userId)
        .then((res) => {
          if (seq !== usernameCheckSeqRef.current) return;
          if (res.available) {
            setUsernameStatus("available");
            setUsernameFeedback(`@${res.normalized} is available`);
          } else {
            setUsernameStatus("unavailable");
            setUsernameFeedback(res.error || `Username "@${res.normalized}" is already taken.`);
          }
        })
        .catch((err) => {
          if (seq !== usernameCheckSeqRef.current) return;
          logWarn("profileSetup.usernameCheck", err);
          setUsernameStatus("idle");
          setUsernameFeedback("");
        });
    }, 320);

    return () => window.clearTimeout(timer);
  }, [step, username, userId]);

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

    const usernameFormat = validateUsernameFormat(username);
    if (!usernameFormat.valid) {
      setError(usernameFormat.error || "Please choose a valid username.");
      return;
    }
    const sanitizedUsername = usernameFormat.normalized;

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

      const usernameAvailability = await checkUsernameAvailability(sanitizedUsername, finalUserId);
      if (!usernameAvailability.available) {
        setUsernameStatus("unavailable");
        setError(usernameAvailability.error || `Username "@${sanitizedUsername}" is already taken.`);
        setStep(1);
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
        profilePhotoUrl: finalPhotoUrl,
        photoRemoved: false,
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

      const pendingAgeConfirmedAtMs = peekPendingAge18Confirmation(finalUserId);
      if (pendingAgeConfirmedAtMs || currentUserProfile?.ageConfirmed18Plus === true) {
        rawProfileData.ageConfirmed18Plus = true;
        rawProfileData.ageConfirmedAt =
          currentUserProfile?.ageConfirmedAt ?? new Date(pendingAgeConfirmedAtMs || Date.now());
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
        ).catch((err) => {
          logWarn("profile.privateAccount.write", err);
        });
      }

      safeLocalStorage.removeItem(getPendingGoogleUsernameStorageKey(finalUserId));
      clearPendingAge18Confirmation(finalUserId);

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

  const handleNextStep = async () => {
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
      const usernameFormat = validateUsernameFormat(username);
      if (!usernameFormat.valid) {
        setError(usernameFormat.error || "Please choose a valid username to continue.");
        return;
      }
      setLoading(true);
      try {
        const availability = await checkUsernameAvailability(
          usernameFormat.normalized,
          auth.currentUser?.uid || userId
        );
        if (!availability.available) {
          setUsernameStatus("unavailable");
          const msg = availability.error || `Username "@${usernameFormat.normalized}" is already taken.`;
          setUsernameFeedback(msg);
          setError(msg);
          return;
        }
        setUsername(availability.normalized);
        setStep(2);
        scrollToTop();
      } finally {
        setLoading(false);
      }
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
      void handleNextStep();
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
      className="h-full w-full flex-1 bg-[#F7F9FC] text-[#15202E] font-sans overflow-y-auto overflow-x-hidden overscroll-y-contain mobile-scroll touch-pan-y"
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
                        ? "bg-[#1B4370] cursor-pointer"
                        : isCurrent
                        ? "bg-[#1B4370] cursor-default"
                        : "bg-[#CBD5E1] cursor-default"
                    }`}
                  />
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[#15202E]">
                {stepMeta.tag}
              </span>
              <span className="text-[12px] font-medium text-[#526275] tabular-nums">
                Step {step} of 3
              </span>
            </div>

            <h1 className="font-display text-[23px] sm:text-[26px] font-bold mt-1 text-[#15202E] tracking-[-0.025em] leading-tight text-balance">
              {stepMeta.title}
            </h1>
            <p className="text-[#526275] text-[13.5px] mt-1 leading-relaxed">
              {stepMeta.subtitle}
            </p>
          </header>

          <form onSubmit={handleWizardFormSubmit} noValidate className="flex flex-col gap-4 w-full min-w-0">
            {/* STEP 1 OF 3: PHOTO + NAME + USERNAME */}
            {step === 1 && (
              <section className="w-full bg-[#FFFFFF] border border-[#E2E8F0] p-4 sm:p-6 rounded-[24px] shadow-[0_6px_24px_-8px_rgba(27,67,112,0.06)] space-y-5 animate-fade-in">
                <div className="flex flex-col items-center text-center gap-3.5">
                  <div className="relative">
                    <img
                      src={photoUrl}
                      alt="Selected Profile Avatar"
                      referrerPolicy="no-referrer"
                      className="w-24 h-24 rounded-full object-cover border-2 border-[#E2E8F0] bg-[#EBF1F8] shadow-xs"
                    />
                    <label
                      htmlFor="onboarding-upload-photo"
                      aria-label="Upload custom profile photo"
                      className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-[#1B4370] hover:bg-[#133154] text-white border-2 border-[#FFFFFF] flex items-center justify-center cursor-pointer transition shadow-sm"
                    >
                      <Camera className="w-3.5 h-3.5" />
                    </label>
                  </div>

                  <div className="flex items-center justify-center">
                    <label
                      htmlFor="onboarding-upload-photo"
                      className="ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#15202E]" />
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
                    <div className="w-full max-w-[220px] bg-[#EBF1F8] rounded-full h-1.5 overflow-hidden">
                      <div
                        className="bg-[#1B4370] h-full transition-all duration-300"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  )}

                  {/* Aesthetic Studio Avatars */}
                  <div className="w-full pt-1 space-y-2">
                    <p className="text-[12px] font-medium text-[#526275]">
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
                                ? "ring-2 ring-[#1B4370] ring-offset-2 ring-offset-[#FFFFFF] scale-105"
                                : "border border-[#E2E8F0] opacity-75 hover:opacity-100"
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

                <div className="pt-4 border-t border-[#E2E8F0] space-y-4">
                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-fullname"
                      className="text-[12px] font-medium text-[#526275]"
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
                      className="w-full min-w-0 h-11 px-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-username"
                      className="text-[12px] font-medium text-[#526275]"
                    >
                      Username
                    </label>
                    <div className="relative w-full min-w-0">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#526275] text-[14px] font-medium pointer-events-none">
                        @
                      </span>
                      <input
                        id="setup-username"
                        type="text"
                        placeholder="alexrivera"
                        value={username}
                        onChange={(e) => {
                          const cleaned = e.target.value
                            .toLowerCase()
                            .replace(/^@+/, "")
                            .replace(/\s+/g, "");
                          setUsername(cleaned);
                          if (error) setError("");
                        }}
                        maxLength={30}
                        className="w-full min-w-0 h-11 pl-8 pr-10 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition"
                        required
                      />
                      <div className="absolute right-3 top-1/2 -translate-y-1/2">
                        {usernameStatus === "checking" && (
                          <Loader2 className="w-4 h-4 animate-spin text-[#1B4370]" />
                        )}
                        {usernameStatus === "available" && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        )}
                        {usernameStatus === "unavailable" && (
                          <AlertTriangle className="w-4 h-4 text-[#B43C3A]" />
                        )}
                      </div>
                    </div>
                    {usernameFeedback && (
                      <p
                        className={`text-[11.5px] font-medium ${
                          usernameStatus === "available"
                            ? "text-emerald-700"
                            : usernameStatus === "unavailable"
                            ? "text-[#B43C3A]"
                            : "text-[#526275]"
                        }`}
                      >
                        {usernameFeedback}
                      </p>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* STEP 2 OF 3: COUNTRY + CITY + LANGUAGES */}
            {step === 2 && (
              <section className="w-full bg-[#FFFFFF] border border-[#E2E8F0] p-4 sm:p-6 rounded-[24px] shadow-[0_6px_24px_-8px_rgba(27,67,112,0.06)] space-y-4 animate-fade-in">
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
                      className="text-[12px] font-medium text-[#526275]"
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
                      className="w-full min-w-0 h-11 px-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition"
                      required
                    />
                  </div>
                </div>

                <div className="pt-4 border-t border-[#E2E8F0] space-y-3 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setup-language-input"
                      className="text-[12px] font-medium text-[#526275]"
                    >
                      Languages spoken
                    </label>
                    <button
                      id="setup-browse-languages-btn"
                      type="button"
                      onClick={() => setLanguagePickerOpen(true)}
                      className="ss-btn ss-btn-secondary ss-btn-sm shrink-0 whitespace-nowrap"
                    >
                      <Search className="w-3.5 h-3.5 text-[#15202E]" />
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
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition"
                    />
                    <button
                      id="setup-add-language"
                      type="button"
                      onClick={addLanguage}
                      className="ss-btn ss-btn-secondary ss-btn-lg !px-3.5 sm:!px-4 shrink-0 whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4 text-[#15202E]" />
                      <span>Add</span>
                    </button>
                  </div>

                  {languages.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {languages.map((lang) => (
                        <span
                          key={lang}
                          className="px-2.5 py-1.5 bg-[#EBF1F8] border border-[#E2E8F0] text-[12.5px] font-medium text-[#15202E] rounded-lg inline-flex items-center gap-1.5 max-w-full"
                        >
                          <span className="truncate">{lang}</span>
                          <button
                            id={`remove-language-${lang}`}
                            type="button"
                            onClick={() => removeLanguage(lang)}
                            aria-label={`Remove ${lang}`}
                            className="text-[#526275] hover:text-[#15202E] transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12px] text-[#526275]">
                      No languages added yet.
                    </p>
                  )}
                </div>
              </section>
            )}

            {/* STEP 3 OF 3: SKILLS + BIO + AVAILABILITY */}
            {step === 3 && (
              <section className="w-full bg-[#FFFFFF] border border-[#E2E8F0] p-4 sm:p-6 rounded-[24px] shadow-[0_6px_24px_-8px_rgba(27,67,112,0.06)] space-y-4 animate-fade-in">
                {/* Skills I Teach */}
                <div className="space-y-2.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setup-teach-input"
                      className="text-[12px] font-semibold text-[#133154]"
                    >
                      Skills you can teach
                    </label>
                    <span className="text-[11.5px] text-[#15202E] tabular-nums font-medium">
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
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition"
                    />
                    <button
                      id="setup-add-teach"
                      type="button"
                      onClick={() => {
                        addSkillTeach();
                        if (error) setError("");
                      }}
                      className="ss-btn ss-btn-secondary ss-btn-lg !px-3.5 sm:!px-4 shrink-0 whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4 text-[#15202E]" />
                      <span>Add</span>
                    </button>
                  </div>

                  {skillsToTeach.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {skillsToTeach.map((skill) => (
                        <span
                          key={skill}
                          className="px-2.5 py-1.5 bg-[#EBF1F8] border border-[#E2E8F0] text-[12.5px] font-medium text-[#133154] rounded-lg inline-flex items-center gap-1.5 max-w-full"
                        >
                          <Check className="w-3 h-3 text-[#15202E] shrink-0" strokeWidth={2.5} />
                          <span className="truncate">{skill}</span>
                          <button
                            id={`remove-teach-${skill}`}
                            type="button"
                            onClick={() => removeSkillTeach(skill)}
                            aria-label={`Remove ${skill}`}
                            className="text-[#15202E] hover:text-[#2C3627] transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Skills I Want To Learn */}
                <div className="pt-4 border-t border-[#E2E8F0] space-y-2.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="setup-learn-input"
                      className="text-[12px] font-semibold text-[#8C6D3A]"
                    >
                      Skills you want to learn
                    </label>
                    <span className="text-[11.5px] text-[#A88348] tabular-nums font-medium">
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
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#A88348] focus:ring-2 focus:ring-[#A88348]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition"
                    />
                    <button
                      id="setup-add-learn"
                      type="button"
                      onClick={() => {
                        addSkillLearn();
                        if (error) setError("");
                      }}
                      className="ss-btn ss-btn-secondary ss-btn-lg !px-3.5 sm:!px-4 shrink-0 whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4 text-[#A88348]" />
                      <span>Add</span>
                    </button>
                  </div>

                  {skillsToLearn.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {skillsToLearn.map((skill) => (
                        <span
                          key={skill}
                          className="px-2.5 py-1.5 bg-[#F7F9FC] border border-[#E2E8F0] text-[12.5px] font-medium text-[#8C6D3A] rounded-lg inline-flex items-center gap-1.5 max-w-full"
                        >
                          <span className="truncate">{skill}</span>
                          <button
                            id={`remove-learn-${skill}`}
                            type="button"
                            onClick={() => removeSkillLearn(skill)}
                            aria-label={`Remove ${skill}`}
                            className="text-[#A88348] hover:text-[#6E542B] transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Short Bio & Availability */}
                <div className="pt-4 border-t border-[#E2E8F0] space-y-4 min-w-0">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="setup-bio"
                        className="text-[12px] font-medium text-[#526275]"
                      >
                        Short bio
                      </label>
                      <span className="text-[11.5px] text-[#526275] tabular-nums">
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
                      className="w-full min-w-0 p-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] resize-none leading-relaxed transition"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 min-w-0">
                    <label
                      htmlFor="setup-availability"
                      className="text-[12px] font-medium text-[#526275]"
                    >
                      Availability
                    </label>
                    <div className="relative w-full min-w-0">
                      <select
                        id="setup-availability"
                        value={availability}
                        onChange={(e) => setAvailability(e.target.value)}
                        className="w-full min-w-0 h-11 pl-3.5 pr-10 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 rounded-xl text-[14px] focus:outline-none text-[#15202E] cursor-pointer appearance-none transition"
                      >
                        {AVAILABILITY_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-[#526275] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>
                </div>
              </section>
            )}

            {error && (
              <div
                ref={errorBannerRef}
                role="alert"
                className="w-full p-3.5 bg-[#FBF3F2] border border-[#EED6D5] rounded-xl text-[13px] font-medium text-[#B43C3A] flex items-start gap-2.5 leading-snug"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#B43C3A]" />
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
                  className="ss-btn ss-btn-secondary ss-btn-lg !h-12 !px-4 sm:!px-5 shrink-0 whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4 text-[#526275]" />
                  <span>Back</span>
                </button>
              )}

              {step < 3 ? (
                <button
                  type="button"
                  disabled={uploading || loading || (step === 1 && usernameStatus === "checking")}
                  onClick={() => void handleNextStep()}
                  className="flex-1 min-w-0 ss-btn ss-btn-primary ss-btn-lg !h-12 !text-[14.5px] whitespace-nowrap"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Checking...</span>
                    </>
                  ) : (
                    <>
                      <span>Continue</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              ) : (
                <button
                  id="setup-submit-btn"
                  type="submit"
                  disabled={loading || uploading}
                  className="flex-1 min-w-0 ss-btn ss-btn-primary ss-btn-lg !h-12 !text-[14.5px] whitespace-nowrap"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Creating Profile...</span>
                    </>
                  ) : (
                    <>
                      <span>Complete Profile Setup</span>
                      <Check className="w-4 h-4" strokeWidth={2.5} />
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
