import type { GestureType } from '../types';

export interface RawEvenEventLike {
  listEvent?: {
    eventType?: number;
    currentSelectItemIndex?: number;
    currentSelectItemName?: string;
  };
  textEvent?: {
    eventType?: number;
  };
  sysEvent?: {
    eventType?: number;
    eventSource?: number;
  };
}

/**
 * Human-readable hardware input origin (Even G2 right/left temple or Even R1 ring).
 */
export function getEventSourceLabel(eventSource?: number): string {
  if (eventSource === 2) return 'R1 Ring';
  if (eventSource === 3) return 'Left Temple';
  if (eventSource === 1) return 'Right Temple';
  return 'Even G2';
}

/**
 * Normalizes Even Realities G2 / R1 Ring / Simulator events into Jarvid gestures.
 *
 * Critical Protobuf quirk:
 * `OsEventTypeList.CLICK_EVENT === 0` is omitted on the Protobuf wire (`eventType === undefined`).
 * Always check explicit non-zero events (DOUBLE_CLICK=3, SCROLL_TOP=1, SCROLL_BOTTOM=2,
 * LONG_PRESS=9, LONG_PRESS_RELEASE=10, and lifecycle/IMU events 4..8) FIRST before treating
 * `0 | undefined` as SINGLE_TAP.
 */
export function normalizeEvenHubGesture(event: RawEvenEventLike): GestureType | null {
  const listEvt = event.listEvent;
  const textEvt = event.textEvent;
  const sysEvt = event.sysEvent;

  if (!listEvt && !textEvt && !sysEvt) return null;

  const rawType = listEvt?.eventType ?? textEvt?.eventType ?? sysEvt?.eventType;

  if (rawType === 3) return 'DOUBLE_TAP';
  if (rawType === 1) return 'SWIPE_UP';
  if (rawType === 2) return 'SWIPE_DOWN';
  if (rawType === 9) return 'LONG_PRESS_START';
  if (rawType === 10) return 'LONG_PRESS_END';

  // Ignore foreground enter/exit (4,5), abnormal/system exit (6,7), IMU (8), or unknown codes
  if (typeof rawType === 'number' && rawType >= 4) {
    return null;
  }

  // CLICK_EVENT = 0 or omitted zero-value field on listEvent / textEvent / sysEvent
  if (rawType === 0 || rawType === undefined) {
    if (sysEvt?.eventSource !== undefined || listEvt !== undefined || textEvt !== undefined) {
      return 'SINGLE_TAP';
    }
  }

  return null;
}
