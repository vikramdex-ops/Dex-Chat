// Which voices a desktop app writes down in a meeting (pure: no window, for tests).
import type { RoomInfo } from '@dex/core';

/** Whose voices this PC writes down: its own, and, as the scribe, those nobody else covers. */
export function voicesToWrite(room: RoomInfo, meDevice: string, meReady: boolean): string[] {
  const writers = room.participants.filter((p) => (p.deviceId === meDevice ? meReady : p.stt) && !p.held).map((p) => p.deviceId).sort();
  const mine = meReady ? [meDevice] : [];
  if (!meReady || writers[0] !== meDevice) return mine;
  return [...mine, ...room.participants.filter((p) => p.deviceId !== meDevice && !p.stt && !p.held).map((p) => p.deviceId)];
}
