import type { FastifyRequest } from "fastify";
import {
  type AuthUser,
  currentUserFromRequest,
  requireAdmin,
  requireCsrf,
} from "./auth/service.js";
import { getSettings } from "./config.js";
import type { DatabaseClient } from "./database.js";
import { HttpError } from "./errors.js";

export async function getCurrentUser(
  db: DatabaseClient,
  request: FastifyRequest,
): Promise<AuthUser> {
  return currentUserFromRequest(db, request, getSettings());
}

export async function getActiveUser(
  db: DatabaseClient,
  request: FastifyRequest,
): Promise<AuthUser> {
  const user = await getCurrentUser(db, request);
  if (!user.is_active) {
    throw new HttpError(401, "Unauthorized");
  }
  return user;
}

export async function getAdminUser(
  db: DatabaseClient,
  request: FastifyRequest,
): Promise<AuthUser> {
  const user = await getActiveUser(db, request);
  requireCsrf(request);
  requireAdmin(user);
  return user;
}

export async function getAdminUserReadonly(
  db: DatabaseClient,
  request: FastifyRequest,
): Promise<AuthUser> {
  const user = await getActiveUser(db, request);
  requireAdmin(user);
  return user;
}
