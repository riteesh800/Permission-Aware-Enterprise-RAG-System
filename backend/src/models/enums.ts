export const AppRole = {
  ADMIN: "ADMIN",
  EMPLOYEE: "EMPLOYEE",
} as const;
export type AppRoleValue = (typeof AppRole)[keyof typeof AppRole];

export const PrincipalType = {
  USER: "USER",
  ROLE: "ROLE",
  GROUP: "GROUP",
  DEPARTMENT: "DEPARTMENT",
  PUBLIC: "PUBLIC",
} as const;
export type PrincipalTypeValue = (typeof PrincipalType)[keyof typeof PrincipalType];

export const AclPermission = {
  READ: "READ",
  DENY_READ: "DENY_READ",
} as const;
export type AclPermissionValue = (typeof AclPermission)[keyof typeof AclPermission];

export const IngestionStatus = {
  PENDING: "PENDING",
  PROCESSING: "PROCESSING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  DISABLED: "DISABLED",
} as const;
export type IngestionStatusValue = (typeof IngestionStatus)[keyof typeof IngestionStatus];

export const AuditStatus = {
  SUCCESS: "SUCCESS",
  DENIED: "DENIED",
  FAILURE: "FAILURE",
  RATE_LIMITED: "RATE_LIMITED",
} as const;
export type AuditStatusValue = (typeof AuditStatus)[keyof typeof AuditStatus];
