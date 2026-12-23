// SPDX-License-Identifier: AGPL-3.0-only
import { forbidden } from './errors.js';

export type Role = 'OWNER' | 'CONTROLLER' | 'ACCOUNTANT' | 'AP_CLERK' | 'APPROVER' | 'EXECUTIVE' | 'AUDITOR';
export const ROLES: Role[] = ['OWNER', 'CONTROLLER', 'ACCOUNTANT', 'AP_CLERK', 'APPROVER', 'EXECUTIVE', 'AUDITOR'];

export type Permission =
  | 'read' | 'export'
  | 'entities.manage' | 'members.manage'
  | 'periods.lock'
  | 'accounts.manage' | 'settings.manage'
  | 'contacts.edit'
  | 'journals.edit' | 'journals.post'
  | 'sales.edit' | 'sales.approve'
  | 'purchases.edit' | 'purchases.approve'
  | 'payments.record'
  | 'bank.code' | 'bank.reconcile';

const ALL: Permission[] = ['read', 'export', 'entities.manage', 'members.manage', 'periods.lock', 'accounts.manage', 'settings.manage', 'contacts.edit', 'journals.edit', 'journals.post', 'sales.edit', 'sales.approve', 'purchases.edit', 'purchases.approve', 'payments.record', 'bank.code', 'bank.reconcile'];

const MATRIX: Record<Role, Permission[]> = {
  OWNER: ALL,
  CONTROLLER: ALL.filter((p) => p !== 'entities.manage' && p !== 'members.manage'),
  ACCOUNTANT: ['read', 'export', 'contacts.edit', 'journals.edit', 'journals.post', 'sales.edit', 'sales.approve', 'purchases.edit', 'purchases.approve', 'payments.record', 'bank.code', 'bank.reconcile'],
  AP_CLERK: ['read', 'contacts.edit', 'purchases.edit', 'bank.code'],
  APPROVER: ['read', 'sales.approve', 'purchases.approve'],
  EXECUTIVE: ['read', 'export'],
  AUDITOR: ['read', 'export'],
};

export function can(role: Role, p: Permission): boolean {
  return MATRIX[role]?.includes(p) ?? false;
}
export function require(role: Role, p: Permission) {
  if (!can(role, p)) throw forbidden(`Your role (${role}) cannot perform ${p}`);
}
export function permissionsFor(role: Role): Permission[] {
  return MATRIX[role] ?? [];
}
