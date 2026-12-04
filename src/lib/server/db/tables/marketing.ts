import { sql } from 'drizzle-orm';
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
import { posts } from './content.ts';
import { users } from './identity.ts';

export const leads = pgTable(
	'leads',
	{
		id: serial('id').primaryKey(),
		email: varchar('email', { length: 320 }).notNull(),
		name: text('name'),
		source: text('source').default('lead_form'),
		sourcePage: text('source_page'),
		status: text('status').default('new'),
		ip: text('ip'),
		userAgent: text('user_agent'),
		resendMessageId: text('resend_message_id'),
		welcomeCompletedAt: timestamp('welcome_completed_at', { withTimezone: true }),
		emailSentAt: timestamp('email_sent_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
		deletedAt: timestamp('deleted_at', { withTimezone: true })
	},
	(t) => [
		index('leads_resend_message_id_idx').on(t.resendMessageId),
		index('leads_created_at_idx').on(t.createdAt),
		index('leads_email_idx').on(t.email),
		uniqueIndex('leads_live_email_unique_idx')
			.on(sql`lower(${t.email})`)
			.where(sql`${t.deletedAt} IS NULL`),
		index('leads_status_idx').on(t.status),
		index('leads_alive_created_at_idx').on(t.deletedAt, t.createdAt)
	]
);

export const contactSubmissions = pgTable(
	'contact_submissions',
	{
		id: serial('id').primaryKey(),
		name: text('name').notNull(),
		email: text('email').notNull(),
		phone: text('phone'),
		company: text('company'),
		message: text('message').notNull(),
		status: text('status').default('unread'),
		readAt: timestamp('read_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
	},
	(t) => [
		index('contact_submissions_status_idx').on(t.status),
		index('contact_submissions_created_at_idx').on(t.createdAt)
	]
);

export const emailEvents = pgTable(
	'email_events',
	{
		id: serial('id').primaryKey(),
		leadId: integer('lead_id').references(() => leads.id, { onDelete: 'set null' }),
		messageId: text('message_id'),
		event: text('event').notNull(),
		metadata: text('metadata'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
		svixId: text('svix_id')
	},
	(t) => [
		index('email_events_lead_id_idx').on(t.leadId),
		index('email_events_message_id_idx').on(t.messageId),
		index('email_events_event_idx').on(t.event),
		index('email_events_created_at_idx').on(t.createdAt),
		uniqueIndex('email_events_svix_id_uq').on(t.svixId)
	]
);

export const userJourneys = pgTable(
	'user_journeys',
	{
		id: serial('id').primaryKey(),
		sessionId: text('session_id').notNull(),
		leadId: integer('lead_id').references(() => leads.id, { onDelete: 'set null' }),
		firstVisitAt: timestamp('first_visit_at', { withTimezone: true }),
		leadCapturedAt: timestamp('lead_captured_at', { withTimezone: true }),
		emailDeliveredAt: timestamp('email_delivered_at', { withTimezone: true }),
		emailOpenedAt: timestamp('email_opened_at', { withTimezone: true }),
		emailClickedAt: timestamp('email_clicked_at', { withTimezone: true }),
		landingPage: text('landing_page'),
		referrer: text('referrer'),
		utmSource: text('utm_source'),
		utmMedium: text('utm_medium'),
		utmCampaign: text('utm_campaign'),
		utmTerm: text('utm_term'),
		utmContent: text('utm_content'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow()
	},
	(t) => [
		index('user_journeys_session_id_idx').on(t.sessionId),
		index('user_journeys_lead_id_idx').on(t.leadId)
	]
);

export const webhooks = pgTable(
	'webhooks',
	{
		id: serial('id').primaryKey(),
		url: text('url').notNull(),
		secret: text('secret'),
		events: text('events').notNull(),
		isActive: boolean('is_active').default(true),
		lastTriggered: timestamp('last_triggered', { withTimezone: true }),
		lastStatus: integer('last_status'),
		failCount: integer('fail_count').default(0),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
	},
	(t) => [index('webhooks_is_active_idx').on(t.isActive)]
);

export const editorialNotes = pgTable(
	'editorial_notes',
	{
		id: serial('id').primaryKey(),
		postId: integer('post_id')
			.notNull()
			.references(() => posts.id, { onDelete: 'cascade' }),
		userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
		content: text('content').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
	},
	(t) => [index('editorial_notes_post_id_idx').on(t.postId)]
);

export const siteSettings = pgTable('site_settings', {
	key: text('key').primaryKey(),
	value: text('value'),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow()
});

export const adminNotifications = pgTable(
	'admin_notifications',
	{
		id: serial('id').primaryKey(),
		type: text('type').notNull(),
		severity: text('severity').notNull().default('info'),
		title: text('title').notNull(),
		body: text('body'),
		targetHref: text('target_href').notNull(),
		sourceTable: text('source_table'),
		sourceId: integer('source_id'),
		dedupeKey: text('dedupe_key').notNull(),
		metadata: jsonb('metadata').$type<Record<string, unknown>>(),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
		readAt: timestamp('read_at', { withTimezone: true }),
		clickedAt: timestamp('clicked_at', { withTimezone: true }),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('admin_notifications_dedupe_key_idx').on(t.dedupeKey),
		index('admin_notifications_read_occurred_idx').on(t.readAt, t.occurredAt),
		index('admin_notifications_type_occurred_idx').on(t.type, t.occurredAt),
		index('admin_notifications_source_idx').on(t.sourceTable, t.sourceId),
		index('admin_notifications_active_occurred_idx')
			.on(t.occurredAt)
			.where(sql`${t.archivedAt} IS NULL`)
	]
);

export const emailSequences = pgTable(
	'email_sequences',
	{
		id: serial('id').primaryKey(),
		name: text('name').notNull(),
		triggerSource: text('trigger_source').notNull().default('lead_magnet'),
		isActive: boolean('is_active').notNull().default(false),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [index('email_sequences_trigger_active_idx').on(t.triggerSource, t.isActive)]
);

export const emailSequenceSteps = pgTable(
	'email_sequence_steps',
	{
		id: serial('id').primaryKey(),
		sequenceId: integer('sequence_id')
			.notNull()
			.references(() => emailSequences.id, { onDelete: 'cascade' }),
		stepIndex: integer('step_index').notNull(),
		delayDays: integer('delay_days').notNull().default(7),
		subject: text('subject').notNull(),
		bodyHtml: text('body_html').notNull(),
		isActive: boolean('is_active').notNull().default(true),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [uniqueIndex('email_sequence_steps_seq_step_idx').on(t.sequenceId, t.stepIndex)]
);

export const emailEnrollments = pgTable(
	'email_enrollments',
	{
		id: serial('id').primaryKey(),
		leadId: integer('lead_id')
			.notNull()
			.references(() => leads.id, { onDelete: 'cascade' }),
		sequenceId: integer('sequence_id')
			.notNull()
			.references(() => emailSequences.id, { onDelete: 'cascade' }),
		currentStep: integer('current_step').notNull().default(0),
		status: text('status').notNull().default('active'),
		nextSendAt: timestamp('next_send_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('email_enrollments_status_next_send_idx').on(t.status, t.nextSendAt),
		index('email_enrollments_lead_id_idx').on(t.leadId),
		uniqueIndex('email_enrollments_lead_seq_idx').on(t.leadId, t.sequenceId)
	]
);

export const emailSends = pgTable(
	'email_sends',
	{
		id: serial('id').primaryKey(),
		enrollmentId: integer('enrollment_id')
			.notNull()
			.references(() => emailEnrollments.id, { onDelete: 'cascade' }),
		stepIndex: integer('step_index').notNull(),
		resendMessageId: text('resend_message_id'),
		sentAt: timestamp('sent_at', { withTimezone: true }),
		status: text('status').notNull().default('pending'),
		payload: jsonb('payload').$type<{
			from: string;
			to: string;
			replyTo?: string;
			subject: string;
			html: string;
			headers: Record<string, string>;
		}>(),
		firstAttemptAt: timestamp('first_attempt_at', { withTimezone: true }),
		leaseToken: text('lease_token'),
		leaseUntil: timestamp('lease_until', { withTimezone: true }),
		attempts: integer('attempts').notNull().default(0),
		lastError: text('last_error')
	},
	(t) => [
		uniqueIndex('email_sends_enrollment_step_idx').on(t.enrollmentId, t.stepIndex),
		index('email_sends_resend_message_id_idx').on(t.resendMessageId)
	]
);

export const emailSuppressions = pgTable(
	'email_suppressions',
	{
		id: serial('id').primaryKey(),
		email: varchar('email', { length: 320 }).notNull(),
		reason: text('reason').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [uniqueIndex('email_suppressions_email_idx').on(t.email)]
);

export const scheduledCalls = pgTable(
	'scheduled_calls',
	{
		id: serial('id').primaryKey(),
		name: text('name'),
		email: varchar('email', { length: 320 }).notNull(),
		scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
		endAt: timestamp('end_at', { withTimezone: true }),
		status: text('status').notNull().default('scheduled'),
		calendlyEventUri: text('calendly_event_uri').notNull(),
		inviteeUri: text('invitee_uri'),
		payloadJson: jsonb('payload_json').$type<Record<string, unknown>>(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('scheduled_calls_event_uri_idx').on(t.calendlyEventUri),
		index('scheduled_calls_scheduled_at_idx').on(t.scheduledAt),
		index('scheduled_calls_email_idx').on(t.email),
		index('scheduled_calls_status_idx').on(t.status)
	]
);

export const campaigns = pgTable(
	'campaigns',
	{
		id: serial('id').primaryKey(),
		name: text('name').notNull(),
		type: text('type').notNull().default('popup'),
		status: text('status').notNull().default('draft'),
		targetingJson: jsonb('targeting_json').$type<Record<string, unknown>>(),
		contentJson: jsonb('content_json').$type<Record<string, unknown>>(),
		startsAt: timestamp('starts_at', { withTimezone: true }),
		endsAt: timestamp('ends_at', { withTimezone: true }),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [
		index('campaigns_status_alive_idx').on(t.status, t.deletedAt),
		index('campaigns_alive_created_idx').on(t.deletedAt, t.createdAt)
	]
);

export const campaignVariants = pgTable(
	'campaign_variants',
	{
		id: serial('id').primaryKey(),
		campaignId: integer('campaign_id')
			.notNull()
			.references(() => campaigns.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		weight: integer('weight').notNull().default(50),
		contentJson: jsonb('content_json').$type<Record<string, unknown>>()
	},
	(t) => [uniqueIndex('campaign_variants_campaign_key_idx').on(t.campaignId, t.key)]
);

export const campaignEvents = pgTable(
	'campaign_events',
	{
		id: bigserial('id', { mode: 'bigint' }).primaryKey(),
		campaignId: integer('campaign_id')
			.notNull()
			.references(() => campaigns.id, { onDelete: 'cascade' }),
		variantKey: text('variant_key'),
		type: text('type').notNull(),
		sessionId: text('session_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(t) => [index('campaign_events_campaign_type_created_idx').on(t.campaignId, t.type, t.createdAt)]
);

export type Lead = typeof leads.$inferSelect;
export type NewLead = typeof leads.$inferInsert;
export type ContactSubmission = typeof contactSubmissions.$inferSelect;
export type NewContactSubmission = typeof contactSubmissions.$inferInsert;
export type EmailEvent = typeof emailEvents.$inferSelect;
export type NewEmailEvent = typeof emailEvents.$inferInsert;
export type UserJourney = typeof userJourneys.$inferSelect;
export type NewUserJourney = typeof userJourneys.$inferInsert;
export type Webhook = typeof webhooks.$inferSelect;
export type NewWebhook = typeof webhooks.$inferInsert;
export type AdminNotification = typeof adminNotifications.$inferSelect;
export type NewAdminNotification = typeof adminNotifications.$inferInsert;
export type EditorialNote = typeof editorialNotes.$inferSelect;
export type NewEditorialNote = typeof editorialNotes.$inferInsert;
export type SiteSetting = typeof siteSettings.$inferSelect;
export type EmailSequence = typeof emailSequences.$inferSelect;
export type NewEmailSequence = typeof emailSequences.$inferInsert;
export type EmailSequenceStep = typeof emailSequenceSteps.$inferSelect;
export type NewEmailSequenceStep = typeof emailSequenceSteps.$inferInsert;
export type EmailEnrollment = typeof emailEnrollments.$inferSelect;
export type NewEmailEnrollment = typeof emailEnrollments.$inferInsert;
export type EmailSend = typeof emailSends.$inferSelect;
export type NewEmailSend = typeof emailSends.$inferInsert;
export type EmailSuppression = typeof emailSuppressions.$inferSelect;
export type NewEmailSuppression = typeof emailSuppressions.$inferInsert;
export type ScheduledCall = typeof scheduledCalls.$inferSelect;
export type NewScheduledCall = typeof scheduledCalls.$inferInsert;
export type Campaign = typeof campaigns.$inferSelect;
export type NewCampaign = typeof campaigns.$inferInsert;
export type CampaignVariant = typeof campaignVariants.$inferSelect;
export type NewCampaignVariant = typeof campaignVariants.$inferInsert;
export type CampaignEvent = typeof campaignEvents.$inferSelect;
export type NewCampaignEvent = typeof campaignEvents.$inferInsert;
