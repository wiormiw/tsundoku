import { pgRole } from 'drizzle-orm/pg-core';

/** The group every API login role belongs to; policies and grants name it, never a login. */
export const APP_ROLE = 'tsundoku_app';
/** Created by the first migration, so Drizzle must only reference it. */
export const appRole = pgRole(APP_ROLE).existing();
