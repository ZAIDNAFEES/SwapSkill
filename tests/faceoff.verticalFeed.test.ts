import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("faceOffService exports progressive pagination helper without requiring composite indexes", () => {
  const svcSrc = readSource("src/services/faceOffService.ts");

  assert.match(svcSrc, /export interface FaceOffExplorePage/);
  assert.match(svcSrc, /export async function fetchExploreFaceOffBattlesPage/);
  assert.match(svcSrc, /where\("isPublic", "==", true\), limit\(requestedLimit\)/);
  assert.match(svcSrc, /hasMore/);
  assert.match(svcSrc, /nextLimit/);
});

test("FaceOffBattleDetailModal supports embedded vertical feed mode with windowed hydration & preserved interactions", () => {
  const detailSrc = readSource("src/components/faceoff/FaceOffBattleDetailModal.tsx");

  // Windowed hydration props
  assert.match(detailSrc, /embedded\?: boolean/);
  assert.match(detailSrc, /isNearViewport\?: boolean/);
  assert.match(detailSrc, /isActivePost\?: boolean/);

  // Gates heavy Firestore loading, saved listener, and 1s countdown on visibility
  assert.match(detailSrc, /if \(!isNearViewport\) return;\s*void loadDetail\(false\);/);
  assert.match(detailSrc, /if \(!isActivePost\) return;/);

  // Scoped Escape key handling so internal sheets close before exiting the feed
  assert.match(detailSrc, /e\.stopImmediatePropagation\(\)/);
  assert.match(detailSrc, /else if \(!embedded\) \{\s*onClose\(\);\s*\}/);

  // Preserves VS layout, Winner badge, Likes, Comments, Share, Save, and View Votes
  assert.match(detailSrc, /data-embedded-battle-id=\{battleId\}/);
  assert.match(detailSrc, /rounded-2xl sm:rounded-3xl border border-black\/\[0\.08\]/);
  assert.match(detailSrc, /Winner/);
  assert.match(detailSrc, /View votes/);
  assert.match(detailSrc, /FaceOffCommentsSheet/);
  assert.match(detailSrc, /FaceOffShareModal/);
  assert.match(detailSrc, /toggleSaveFaceOffChallenge/);
  // Secondary details organized in subtle footer separate from Like/Comment/Share/Save action row
  assert.match(detailSrc, /Clean Action Row: Only Essential Actions \(Like, Comment, Share, Save\)/);
  assert.match(detailSrc, /Subtle Organized Secondary Details: Votes & Comments/);
});

test("FaceOffVerticalFeedViewer provides portaled Reels snap-mandatory viewer, windowed mounting, missing-challenge fetch fallback, states, and scroll snapshot helpers", () => {
  const viewerSrc = readSource("src/components/faceoff/FaceOffVerticalFeedViewer.tsx");
  const slideSrc = readSource("src/components/faceoff/FaceOffReelSlide.tsx");

  // Portaled above ancestor CSS transform/overflow containers
  assert.match(viewerSrc, /createPortal/);
  assert.match(viewerSrc, /snap-y snap-mandatory/);
  assert.match(viewerSrc, /snap-start snap-always/);
  assert.match(viewerSrc, /bg-\[#07090E\]/);
  assert.match(viewerSrc, /md:rounded-\[28px\]/);
  assert.match(viewerSrc, /IntersectionObserver/);
  assert.match(viewerSrc, /Math\.abs\(idx - activeIndex\) <= 2/);
  assert.match(viewerSrc, /Math\.abs\(idx - activeIndex\) <= 1/);
  assert.match(viewerSrc, /idx === activeIndex/);
  assert.match(viewerSrc, /useLayoutEffect/);
  assert.match(viewerSrc, /useBackHandler\(true, onClose\)/);
  assert.match(viewerSrc, /fetchFaceOffBattleDetail/);
  assert.match(viewerSrc, /Could not open challenge/);
  assert.match(viewerSrc, /No challenges available/);
  assert.match(viewerSrc, /export function captureScrollSnapshot/);
  assert.match(viewerSrc, /export function restoreScrollSnapshot/);
  assert.match(viewerSrc, /Loading more challenges\.\.\./);
  assert.match(viewerSrc, /<FaceOffReelSlide/);

  // Reels slide supports lazy video, pause when inactive, floating Like/Comment/Share/Save actions
  assert.match(slideSrc, /videoRef\.current/);
  assert.match(slideSrc, /vid\.pause\(\)/);
  assert.match(slideSrc, /toggleFaceOffBattleLike/);
  assert.match(slideSrc, /toggleSaveFaceOffChallenge/);
  assert.match(slideSrc, /FaceOffCommentsSheet/);
  assert.match(slideSrc, /FaceOffShareModal/);
});

test("FaceOffExploreView, ProfileChallengesGallery, SearchView, and DM cards launch FaceOffVerticalFeedViewer and preserve scroll", () => {
  const exploreSrc = readSource("src/components/faceoff/FaceOffExploreView.tsx");
  const profileSrc = readSource("src/components/faceoff/ProfileChallengesGallery.tsx");
  const searchSrc = readSource("src/components/SearchView.tsx");
  const dmSrc = readSource("src/components/chat/MemoizedMessageRow.tsx");
  const detailSrc = readSource("src/components/faceoff/FaceOffBattleDetailModal.tsx");

  // FaceOffExploreView keeps compact cards/tabs and always opens Reels viewer with My Battles + Saved support
  assert.match(exploreSrc, /id:\s*"explore"/);
  assert.match(exploreSrc, /id:\s*"my_battles"/);
  assert.match(exploreSrc, /id:\s*"rankings"/);
  assert.match(exploreSrc, /section === "my_battles"/);
  assert.match(exploreSrc, /<FaceOffVerticalFeedViewer/);
  assert.match(exploreSrc, /fetchExploreFaceOffBattlesPage/);
  assert.match(exploreSrc, /captureScrollSnapshot\(rootRef\.current\)/);
  assert.match(exploreSrc, /restoreScrollSnapshot\(savedScrollRef\.current\)/);
  assert.match(exploreSrc, /handleLoadMoreFeed/);

  // ProfileChallengesGallery opens Reels viewer for Uploaded, Completed, and Saved challenges
  assert.match(profileSrc, /"uploaded" \| "completed" \| "saved"/);
  assert.match(profileSrc, /<FaceOffVerticalFeedViewer/);
  assert.match(profileSrc, /captureScrollSnapshot\(galleryRef\.current\)/);
  assert.match(profileSrc, /restoreScrollSnapshot\(savedScrollRef\.current\)/);

  // SearchView & DM cards route cleanly into Reels viewer
  assert.match(searchSrc, /<FaceOffVerticalFeedViewer/);
  assert.match(searchSrc, /captureScrollSnapshot\(searchRootRef\.current\)/);
  assert.match(searchSrc, /restoreScrollSnapshot\(savedSearchScrollRef\.current\)/);
  assert.match(dmSrc, /detail:\s*\{\s*battleId\s*\}/);

  // Standalone Studio/Detail modal also portals cleanly over Reels
  assert.match(detailSrc, /createPortal\(modalTree,\s*document\.body\)/);
});

test("captureScrollSnapshot and restoreScrollSnapshot round-trip window and ancestor scroll offsets", async () => {
  const { captureScrollSnapshot, restoreScrollSnapshot } = await import(
    "../src/components/faceoff/FaceOffVerticalFeedViewer"
  );

  const mockScroller = {
    scrollTop: 420,
    scrollLeft: 0,
    scrollHeight: 2000,
    clientHeight: 700,
    scrollWidth: 390,
    clientWidth: 390,
    isConnected: true,
    parentElement: null as any,
  };
  const mockAnchor = {
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 200,
    clientHeight: 200,
    scrollWidth: 390,
    clientWidth: 390,
    isConnected: true,
    parentElement: mockScroller,
  };

  const prevWindow = (globalThis as any).window;
  let restoredTo: { left?: number; top?: number; behavior?: string } | null = null;
  (globalThis as any).window = {
    scrollX: 0,
    scrollY: 315,
    scrollTo: (opts: { left?: number; top?: number; behavior?: string }) => {
      restoredTo = opts;
    },
  };

  try {
    const snap = captureScrollSnapshot(mockAnchor as unknown as HTMLElement);
    assert.equal(snap.windowY, 315);
    assert.equal(snap.containers.length, 1);
    assert.equal(snap.containers[0].scrollTop, 420);

    // Simulate scroll shift
    mockScroller.scrollTop = 0;
    restoreScrollSnapshot(snap);

    assert.equal(mockScroller.scrollTop, 420);
    assert.deepEqual(restoredTo, { left: 0, top: 315, behavior: "auto" });
  } finally {
    (globalThis as any).window = prevWindow;
  }
});
