import { randomInt } from "crypto";

/** A temporary password: letters, digits and one symbol, easy to read aloud. */
export function generateTempPassword(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 9; i++) out += chars[randomInt(chars.length)];
  return out + "!";
}
