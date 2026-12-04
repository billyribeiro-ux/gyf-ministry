import {
	bigserial,
	boolean,
	index,
	integer,
	jsonb,
	pgTable,
	serial,
	text,
	timestamp,
	uniqueIndex,
	varchar
} from 'drizzle-orm/pg-core';

export const users = pgTable(
	'users',
	{
		id: serial('id').primaryKey(),
		name: text('name').notNull(),
		email: varchar('email', { length: 320 }).notNull().unique(),
		passwordHash: text('password_hash'),
		role: text('role').notNull().default('subscriber'),
		avatarUrl: text('avatar_url'),
		bio: text('bio'),
		socialLinks: text('social_links'),
		isActive: boolean('is_active').notNull().default(true),
		inviteToken: text('invite_token'),
		inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
		lastActiveAt: timestamp('last_active_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('users_invite_token_idx').on(t.inviteToken),
		index('users_last_active_at_idx').on(t.lastActiveAt)
	]
);

export const adminSessions = pgTable(
	'admin_sessions',
	{
		tokenHash: text('token_hash').primaryKey(),
		userId: integer('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		userAgent: text('user_agent'),
		ip: text('ip'),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('admin_sessions_expires_at_idx').on(t.expiresAt),
		index('admin_sessions_user_id_idx').on(t.userId),
		index('admin_sessions_absolute_expires_at_idx').on(t.absoluteExpiresAt)
	]
);

export type AdminSession = typeof adminSessions.$inferSelect;
export type NewAdminSession = typeof adminSessions.$inferInsert;

export const rateLimitBuckets = pgTable(
	'rate_limit_buckets',
	{
		key: varchar('key', { length: 191 }).primaryKey(),
		count: integer('count').notNull().default(0),
		resetAt: timestamp('reset_at', { withTimezone: true }).notNull()
	},
	(t) => [index('rate_limit_buckets_reset_at_idx').on(t.resetAt)]
);

export const passwordResetTokens = pgTable(
	'password_reset_tokens',
	{
		tokenHash: text('token_hash').primaryKey(),
		userId: integer('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		email: text('email').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		usedAt: timestamp('used_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('password_reset_tokens_user_id_idx').on(t.userId),
		index('password_reset_tokens_expires_at_idx').on(t.expiresAt)
	]
);

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;

export const authEvents = pgTable(
	'auth_events',
	{
		id: serial('id').primaryKey(),
		userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
		eventType: text('event_type').notNull(),
		success: boolean('success').notNull(),
		ip: text('ip'),
		userAgent: text('user_agent'),
		metadata: jsonb('metadata').$type<Record<string, unknown>>(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('auth_events_user_created_idx').on(t.userId, t.createdAt),
		index('auth_events_type_created_idx').on(t.eventType, t.createdAt)
	]
);

export type AuthEvent = typeof authEvents.$inferSelect;
export type NewAuthEvent = typeof authEvents.$inferInsert;

export type AuthEventType =
	| 'login_succeeded'
	| 'login_failed'
	| 'login_locked_out'
	| 'logout'
	| 'password_reset_requested'
	| 'password_reset_completed'
	| 'password_reset_rejected'
	| 'sessions_revoked'
	| 'admin_password_rotated';

export const notificationPreferences = pgTable(
	'notification_preferences',
	{
		id: serial('id').primaryKey(),
		userId: integer('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		type: text('type').notNull(),
		enabled: boolean('enabled').notNull().default(true),
		digestFrequency: text('digest_frequency').notNull().default('immediate'),
		quietHoursStart: text('quiet_hours_start'),
		quietHoursEnd: text('quiet_hours_end'),
		tz: text('tz').notNull().default('UTC'),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [uniqueIndex('notification_prefs_user_type_uq').on(t.userId, t.type)]
);

export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type NewNotificationPreference = typeof notificationPreferences.$inferInsert;

export const integrationConnections = pgTable(
	'integration_connections',
	{
		id: serial('id').primaryKey(),
		provider: text('provider').notNull(),
		displayName: text('display_name').notNull(),
		enabled: boolean('enabled').notNull().default(false),
		status: text('status').notNull().default('not_configured'),
		config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
		secretCiphertext: text('secret_ciphertext'),
		secretLastFour: text('secret_last_four'),
		secretUpdatedAt: timestamp('secret_updated_at', { withTimezone: true }),
		lastTestStatus: text('last_test_status'),
		lastTestAt: timestamp('last_test_at', { withTimezone: true }),
		lastTestError: text('last_test_error'),
		lastTestEvidence: jsonb('last_test_evidence').$type<Record<string, unknown>>(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('integration_connections_provider_idx').on(t.provider),
		index('integration_connections_status_idx').on(t.status),
		index('integration_connections_enabled_idx').on(t.enabled)
	]
);

export const integrationTestRuns = pgTable(
	'integration_test_runs',
	{
		id: serial('id').primaryKey(),
		connectionId: integer('connection_id').references(() => integrationConnections.id, {
			onDelete: 'set null'
		}),
		provider: text('provider').notNull(),
		status: text('status').notNull(),
		error: text('error'),
		evidence: jsonb('evidence').$type<Record<string, unknown>>(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('integration_test_runs_connection_created_idx').on(t.connectionId, t.createdAt),
		index('integration_test_runs_provider_created_idx').on(t.provider, t.createdAt)
	]
);

export const consentRecords = pgTable(
	'consent_records',
	{
		id: bigserial('id', { mode: 'bigint' }).primaryKey(),
		anonId: text('anon_id').notNull(),
		categories: jsonb('categories').$type<Record<string, boolean>>().notNull(),
		policyVersion: integer('policy_version').notNull().default(1),
		ip: text('ip'),
		userAgent: text('user_agent'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('consent_records_anon_id_idx').on(t.anonId),
		index('consent_records_created_at_idx').on(t.createdAt)
	]
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type IntegrationConnection = typeof integrationConnections.$inferSelect;
export type NewIntegrationConnection = typeof integrationConnections.$inferInsert;
export type IntegrationTestRun = typeof integrationTestRuns.$inferSelect;
export type NewIntegrationTestRun = typeof integrationTestRuns.$inferInsert;
export type ConsentRecord = typeof consentRecords.$inferSelect;
export type NewConsentRecord = typeof consentRecords.$inferInsert;

export const ministrySubmission = pgTable('ministry_submission', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	type: text('type').notNull(), // 'prayer' | 'holiday_assistance' | 'friday_session' | 'speaker_inquiry' | 'partner_pledge' | 'devotional_guide'
	name: text('name').notNull(),
	email: text('email'),
	phone: text('phone'),
	city: text('city').default('Wolcott / Waterbury, CT'),
	details: text('details').notNull(),
	metadata: text('metadata'), // JSON string for coat sizes, family size, sponsorship tier, etc.
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export type MinistrySubmission = typeof ministrySubmission.$inferSelect;
export type NewMinistrySubmission = typeof ministrySubmission.$inferInsert;
