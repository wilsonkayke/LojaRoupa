import { SetMetadata } from '@nestjs/common';
import type { Role } from '../auth.types.js';

export const ROLES_KEY = 'auth:roles';
/** Restricts a route (or controller) to the given roles. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
