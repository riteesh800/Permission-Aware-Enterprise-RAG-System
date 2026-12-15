import crypto from "node:crypto";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import jwt from "jsonwebtoken";
import type { Settings } from "../config.js";

// Algorithm.Argon2id = 2 in @node-rs/argon2
const ARGON2_OPTS = {
  algorithm: 2,
  timeCost: 3,
  memoryCost: 65536,
  parallelism: 2,
};

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, ARGON2_OPTS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  try {
    return await argon2Verify(passwordHash, password);
  } catch {
    return false;
  }
}

export function passwordMeetsPolicy(password: string): boolean {
  if (password.length < 6 || password.length > 256) {
    return false;
  }
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumber = /\d/.test(password);
  return hasLetter && hasNumber;
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function hashQuery(query: string): string {
  return crypto.createHash("sha256").update(query.trim().toLowerCase(), "utf8").digest("hex");
}

export function hashIp(ip: string | null | undefined, secret: string): string | null {
  if (!ip) return null;
  return crypto.createHmac("sha256", Buffer.from(secret, "utf8")).update(ip, "utf8").digest("hex");
}

export function createAccessToken(
  settings: Settings,
  userId: string,
  appRole: string,
  tokenVersion: number,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    sub: userId,
    role: appRole,
    tv: tokenVersion,
    type: "access",
    iat: nowSec,
    exp: nowSec + settings.accessTokenMinutes * 60,
    jti: crypto.randomBytes(16).toString("base64url"),
  };
  return jwt.sign(payload, settings.jwtSecret, { algorithm: "HS256" });
}

export function createDeleteVerificationToken(settings: Settings, adminId: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    sub: adminId,
    type: "delete_verification",
    exp: nowSec + 15 * 60,
    jti: crypto.randomBytes(16).toString("base64url"),
  };
  return jwt.sign(payload, settings.jwtSecret, { algorithm: "HS256" });
}

export function createRefreshTokenValue(): string {
  return crypto.randomBytes(48).toString("base64url");
}

export function decodeToken(settings: Settings, token: string): Record<string, unknown> | null {
  try {
    const decoded = jwt.verify(token, settings.jwtSecret, { algorithms: ["HS256"] });
    if (typeof decoded === "object" && decoded !== null) {
      return decoded as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function newCsrfToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function generateUniqueIdentifier(prefix: string): string {
  const n = crypto.randomInt(0, 1_000_000);
  return `${prefix}-${String(n).padStart(6, "0")}`;
}
