interface FrameScheduler {
  getBackgroundThrottling(): boolean;
  setBackgroundThrottling(value: boolean): void;
}

/** Let native async views make progress while their Obsidian window is hidden. */
export function resumeBackgroundFrames(
  contents: FrameScheduler,
  hidden: boolean,
): () => void {
  if (!hidden || !contents.getBackgroundThrottling()) return () => {};
  contents.setBackgroundThrottling(false);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    contents.setBackgroundThrottling(true);
  };
}
