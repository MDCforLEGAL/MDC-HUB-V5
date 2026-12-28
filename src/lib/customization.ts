import type { ProfileCustomization, ProfileFontId, ProfileFrameId } from "./api";
import type { MessageKey } from "../i18n";

export interface FrameOption {
  id: ProfileFrameId;
  level: number;
  kofiOnly?: boolean;
  labelKey: MessageKey;
}

export interface FontOption {
  id: ProfileFontId;
  level: number;
  kofiOnly?: boolean;
  labelKey: MessageKey;
}

/** Keep in sync with the worker catalog in worker/src/index.ts. */
export const PROFILE_FRAMES: FrameOption[] = [
  { id: "", level: 1, labelKey: "custom.frameNone" },
  { id: "ember", level: 2, labelKey: "custom.frameEmber" },
  { id: "aurora", level: 4, labelKey: "custom.frameAurora" },
  { id: "gold", level: 6, labelKey: "custom.frameGold" },
  { id: "crimson", level: 8, labelKey: "custom.frameCrimson" },
  { id: "kofi", level: 0, kofiOnly: true, labelKey: "custom.frameKofi" },
];

export const PROFILE_FONTS: FontOption[] = [
  { id: "", level: 1, labelKey: "custom.fontDefault" },
  { id: "grotesk", level: 3, labelKey: "custom.fontGrotesk" },
  { id: "mono", level: 4, labelKey: "custom.fontMono" },
  { id: "serif", level: 6, labelKey: "custom.fontSerif" },
  { id: "kofi", level: 0, kofiOnly: true, labelKey: "custom.fontKofi" },
];

export const ANIMATED_PROFILE_LEVEL = 5;

export function frameUnlocked(option: FrameOption, level: number, supporter: boolean): boolean {
  return option.kofiOnly ? supporter : level >= option.level;
}

export function fontUnlocked(option: FontOption, level: number, supporter: boolean): boolean {
  return option.kofiOnly ? supporter : level >= option.level;
}

export function animatedUnlocked(level: number, supporter: boolean): boolean {
  return supporter || level >= ANIMATED_PROFILE_LEVEL;
}

function bannerUrlValid(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** Falls back to default styles when a saved option is no longer unlocked. */
export function resolveCustomization(
  value: ProfileCustomization | undefined,
  level: number,
  supporter: boolean,
): ProfileCustomization {
  const frameOption = PROFILE_FRAMES.find((option) => option.id === value?.frame);
  const fontOption = PROFILE_FONTS.find((option) => option.id === value?.font);
  return {
    frame:
      frameOption && frameUnlocked(frameOption, level, supporter) ? frameOption.id : "",
    font: fontOption && fontUnlocked(fontOption, level, supporter) ? fontOption.id : "",
    animated: Boolean(value?.animated) && animatedUnlocked(level, supporter),
    bannerUrl: bannerUrlValid(value?.bannerUrl) ? value.bannerUrl : "",
  };
}
