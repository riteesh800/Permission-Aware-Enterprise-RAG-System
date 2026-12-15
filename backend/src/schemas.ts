import { z } from "zod";

export const LoginRequestSchema = z.object({
  identifier: z.string().min(1).max(320),
  password: z.string().min(1).max(256),
  company_name: z.string().nullable().optional(),
});

export const SendOtpRequestSchema = z.object({
  email: z.string().email(),
});

export const VerifyAdminRegistrationRequestSchema = z.object({
  full_name: z.string().min(1).max(200),
  company_name: z.string().min(1).max(200),
  email: z.string().email(),
  password: z.string().min(6).max(256),
  otp: z.string().min(6).max(6),
});

export const ForgotPasswordResetRequestSchema = z.object({
  email: z.string().email(),
  otp: z.string().min(6).max(6),
  new_password: z.string().min(6).max(256),
});

export const VerifyOtpRequestSchema = z.object({
  email: z.string().email(),
  otp: z.string().min(6).max(6),
});

export const ChangePasswordRequestSchema = z.object({
  current_password: z.string().min(1).max(256),
  new_password: z.string().min(6).max(256),
});

export const CreateUserRequestSchema = z.object({
  email: z.string().min(3).max(320),
  full_name: z.string().min(1).max(200),
  password: z.string().min(6).max(256),
  department_id: z.string().nullable().optional(),
  app_role: z.string().default("EMPLOYEE"),
  unique_identifier: z.string().nullable().optional(),
  must_change_password: z.boolean().default(true),
});

export const PatchUserRequestSchema = z.object({
  full_name: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  department_id: z.string().nullable().optional(),
  is_active: z.boolean().nullable().optional(),
  must_change_password: z.boolean().nullable().optional(),
  app_role: z.string().nullable().optional(),
  role_ids: z.array(z.string()).nullable().optional(),
  group_ids: z.array(z.string()).nullable().optional(),
});

export const ResetPasswordRequestSchema = z.object({
  password: z.string().min(6).max(256),
  must_change_password: z.boolean().default(true),
});

export const DeleteUserRequestSchema = z
  .object({
    token: z.string().nullable().optional(),
    password: z.string().nullable().optional(),
    confirmation: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

export const VerifyDeleteRequestSchema = z.object({
  password: z.string().nullable().optional(),
  otp: z.string().nullable().optional(),
});

export const AclEntrySchema = z.object({
  principal_type: z.string(),
  principal_id: z.string().nullable().optional(),
  permission: z.string().default("READ"),
  department_scoped: z.boolean().default(false),
});

export const PatchDocumentRequestSchema = z.object({
  title: z.string().nullable().optional(),
  department_id: z.string().nullable().optional(),
  owner_user_id: z.string().nullable().optional(),
  acls: z.array(AclEntrySchema).nullable().optional(),
  disabled: z.boolean().nullable().optional(),
});

export const ChatRequestSchema = z.object({
  query: z.string().min(1).max(4000),
  conversation_id: z.string().nullable().optional(),
});

export const CreateDepartmentRequestSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().nullable().optional(),
});

export interface UserPublic {
  id: string;
  unique_identifier: string;
  email: string;
  full_name: string;
  app_role: string;
  department_id: string | null;
  is_active: boolean;
  must_change_password: boolean;
  company_name?: string | null;
  role_names: string[];
  group_names: string[];
  role_ids: string[];
  group_ids: string[];
}
