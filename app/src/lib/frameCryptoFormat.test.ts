import { describe, expect, it } from "vitest";
import { clearBytes, decryptFrame, deriveKey, encryptFrame, frameKeyIndex, ratchetMaterial } from "./frameCryptoFormat";

const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("hex");
const material = () => Uint8Array.from({ length: 32 }, (_, i) => i);

describe("frame encryption of large calls", () => {
  it("ratchets like the core (crates/chat-core/src/engine/sfu_keys.rs) and the phones", async () => {
    expect(hex(await ratchetMaterial(material()))).toBe("2d2c30656badfc907106a82d289ddb51f48a19e3970aa7b20983da2a4acd7903");
  });

  it("keeps the header in the clear, binds it, and round-trips", async () => {
    const key = await deriveKey(material());
    const frame = Uint8Array.from([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0x68, 0x01, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const clear = clearBytes("video", true);
    const iv = new Uint8Array(12).fill(7);
    const sealed = await encryptFrame(key, 5, frame, clear, iv);
    // Header, ciphertext + 16-byte tag, IV, IV length, key index.
    expect(sealed.byteLength).toBe(frame.byteLength + 16 + 14);
    expect(hex(sealed.subarray(0, 10))).toBe(hex(frame.subarray(0, 10)));
    expect(hex(sealed.subarray(10, 19))).not.toBe(hex(frame.subarray(10)));
    expect(sealed[sealed.byteLength - 2]).toBe(12);
    expect(frameKeyIndex(sealed, clear)).toBe(5);
    expect(hex((await decryptFrame(key, sealed, clear))!)).toBe(hex(frame));
    // The media server may read the header, not change it.
    const tampered = sealed.slice();
    tampered[6] ^= 1;
    expect(await decryptFrame(key, tampered, clear)).toBeNull();
    // Another sender's key does not decrypt it (a relabelled stream shows nothing).
    const other = await deriveKey(new Uint8Array(32).fill(9));
    expect(await decryptFrame(other, sealed, clear)).toBeNull();
  });

  it("a receiver that ratchets follows a sender that moved its key forward", async () => {
    const next = await ratchetMaterial(material());
    const sealed = await encryptFrame(await deriveKey(next), 0, Uint8Array.from([0xfc, 1, 2, 3]), 1, new Uint8Array(12));
    expect(await decryptFrame(await deriveKey(material()), sealed, 1)).toBeNull();
    expect(await decryptFrame(await deriveKey(await ratchetMaterial(material())), sealed, 1)).not.toBeNull();
  });

  it("refuses what is not one of our frames", () => {
    expect(frameKeyIndex(new Uint8Array(10), 1)).toBeNull();
    const fake = new Uint8Array(40);
    fake[38] = 12;
    fake[39] = 16;
    expect(frameKeyIndex(fake, 1)).toBeNull();
    expect(clearBytes("audio", false)).toBe(1);
    expect(clearBytes("video", false)).toBe(3);
  });
});
