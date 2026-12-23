import { relations, sql } from 'drizzle-orm'
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

const timestamps = {
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
}

export const admins = sqliteTable('admins', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  username: text('username').notNull().unique(),
  role: text('role').notNull(),
  passwordHash: text('password_hash'),
  salt: text('salt'),
  provider: text('provider').notNull().default('credentials'),
  avatarUrl: text('avatar_url'),
  ...timestamps,
})

export const adminHomePreferences = sqliteTable('admin_home_preferences', {
  adminId: text('admin_id').primaryKey().notNull().references(() => admins.id, { onDelete: 'cascade' }),
  homePath: text('home_path').notNull().default('/admin/songs'),
})

export const adminSessions = sqliteTable('admin_sessions', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique(),
  userId: text('user_id')
    .notNull()
    .references(() => admins.id, { onDelete: 'cascade' }),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
})

export const adminAccounts = sqliteTable(
  'admin_accounts',
  {
    id: text('id').primaryKey(),
    adminId: text('admin_id')
      .notNull()
      .references(() => admins.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    email: text('email'),
    username: text('username'),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('admin_accounts_provider_identity_unique').on(table.provider, table.providerAccountId),
    uniqueIndex('admin_accounts_admin_provider_unique').on(table.adminId, table.provider),
  ],
)

export const adminOauthStates = sqliteTable('admin_oauth_states', {
  stateHash: text('state_hash').primaryKey(),
  provider: text('provider').notNull(),
  action: text('action').notNull(),
  adminId: text('admin_id'),
  sessionHash: text('session_hash'),
  expiresAt: integer('expires_at').notNull(),
})

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  ...timestamps,
})

export const session = sqliteTable('session', {
  id: text('id').primaryKey(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  token: text('token').notNull().unique(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  ...timestamps,
})

export const account = sqliteTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
  refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
  scope: text('scope'),
  password: text('password'),
  ...timestamps,
})

export const verification = sqliteTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  ...timestamps,
})

export const gigs = sqliteTable('gigs', {
  id: text('id').primaryKey(),
  date: integer('date', { mode: 'timestamp_ms' }).notNull(),
  venue: text('venue').notNull(),
  city: text('city').notNull(),
  ticketUrl: text('ticket_url'),
  status: text('status', {
    enum: ['upcoming', 'sold_out', 'free', 'cancelled', 'completed'],
  }).default('upcoming'),
  isFree: integer('is_free', { mode: 'boolean' }).notNull().default(false),
  notesSv: text('notes_sv'),
  notesEn: text('notes_en'),
  posterUrl: text('poster_url'),
  setlist: text('setlist'),
  ...timestamps,
})

export const bandMembers = sqliteTable('band_members', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  roleEn: text('role_en'),
  bioSv: text('bio_sv').notNull(),
  bioEn: text('bio_en'),
  photoUrl: text('photo_url'),
  gearSv: text('gear_sv'),
  gearEn: text('gear_en'),
  favoriteChord: text('favorite_chord'),
  favoriteChordEn: text('favorite_chord_en'),
  weaknessSv: text('weakness_sv'),
  weaknessEn: text('weakness_en'),
  coffeeConsumption: text('coffee_consumption'),
  coffeeConsumptionEn: text('coffee_consumption_en'),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
})

export const songs = sqliteTable('songs', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  isOriginal: integer('is_original', { mode: 'boolean' }).notNull().default(false),
  originalArtist: text('original_artist'),
  lyricsBy: text('lyrics_by'),
  musicBy: text('music_by'),
  embedProvider: text('embed_provider', {
    enum: ['spotify', 'bandcamp', 'youtube'],
  }).notNull(),
  embedUrl: text('embed_url').notNull(),
  audioUrl: text('audio_url'),
  coverImage: text('cover_image'),
  duration: integer('duration'),
  lyrics: text('lyrics'),
  lyricsEn: text('lyrics_en'),
  chords: text('chords'),
  releasedAt: text('released_at'),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
})

export const galleryCategories = sqliteTable(
  'gallery_categories',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    nameSv: text('name_sv').notNull(),
    nameEn: text('name_en').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('gallery_categories_slug_unique').on(table.slug),
    index('gallery_categories_sort_order_idx').on(table.sortOrder),
  ],
)

export const galleryItems = sqliteTable(
  'gallery_items',
  {
    id: text('id').primaryKey(),
    category: text('category', {
      enum: ['photo', 'video', 'fan_central'],
    }).notNull(),
    subcategoryId: text('subcategory_id').references(() => galleryCategories.id, { onDelete: 'set null' }),
    mediaUrl: text('media_url').notNull(),
    frameStyle: text('frame_style', {
      enum: ['polaroid', 'black', 'taped', 'grunge', 'wood', 'pinned', 'random'],
    }).default('random'),
    rotation: integer('rotation').default(0),
    captionSv: text('caption_sv'),
    captionEn: text('caption_en'),
    altTextSv: text('alt_text_sv').notNull(),
    altTextEn: text('alt_text_en'),
    takenAt: integer('taken_at', { mode: 'timestamp_ms' }),
    isEpk: integer('is_epk', { mode: 'boolean' }).notNull().default(false),
    epkTitleSv: text('epk_title_sv'),
    epkTitleEn: text('epk_title_en'),
    epkResolution: text('epk_resolution'),
    showOnBandPage: integer('show_on_band_page', { mode: 'boolean' }).notNull().default(false),
    ...timestamps,
  },
  (table) => [
    index('gallery_items_subcategory_id_idx').on(table.subcategoryId),
  ],
)

export const newsPosts = sqliteTable('news_posts', {
  id: text('id').primaryKey(),
  titleSv: text('title_sv').notNull(),
  titleEn: text('title_en'),
  bodySv: text('body_sv').notNull(),
  bodyEn: text('body_en'),
  coverImageUrl: text('cover_image_url'),
  publishedAt: integer('published_at', { mode: 'timestamp_ms' }),
  ...timestamps,
})

export const subscribers = sqliteTable(
  'subscribers',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    status: text('status', { enum: ['subscribed', 'unsubscribed'] })
      .notNull()
      .default('subscribed'),
    brevoContactId: text('brevo_contact_id'),
    subscribedAt: integer('subscribed_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    unsubscribedAt: integer('unsubscribed_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (table) => [uniqueIndex('subscribers_email_idx').on(table.email)],
)

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  phone: text('phone'),
  eventType: text('event_type'),
  eventDate: text('event_date'),
  venue: text('venue'),
  streetAddress: text('street_address'),
  postalCode: text('postal_code'),
  city: text('city'),
  website: text('website'),
  location: text('location'),
  body: text('body').notNull(),
  status: text('status', { enum: ['unread', 'pending', 'accepted', 'declined', 'archived', 'read'] })
    .notNull()
    .default('unread'),
  adminNotes: text('admin_notes'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  readAt: integer('read_at', { mode: 'timestamp_ms' }),
})

export const socialHashtags = sqliteTable('social_hashtags', {
  id: text('id').primaryKey(),
  tag: text('tag').notNull(),
  category: text('category').notNull().default('all'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
})

export const setlistItems = sqliteTable('setlist_items', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  artist: text('artist'),
  isOriginal: integer('is_original', { mode: 'boolean' }).notNull().default(false),
  setName: text('set_name').notNull().default('Set 1'),
  notes: text('notes'),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
})

export const merchProducts = sqliteTable('merch_products', {
  id: text('id').primaryKey(), // sellableId e.g. w8dZkrLmpBurqyz9gdg8-813-8
  productTypeId: text('product_type_id').notNull(),
  name: text('name').notNull().default('Det 7:e gunget'),
  typeSv: text('type_sv').notNull(),
  typeEn: text('type_en').notNull(),
  categorySv: text('category_sv').notNull().default('Kläder & Mode'),
  categoryEn: text('category_en').notNull().default('Apparel & Clothing'),
  price: text('price').notNull(),
  priceAmount: integer('price_amount').notNull().default(0),
  currency: text('currency').notNull().default('SEK'),
  imageUrl: text('image_url').notNull(),
  productUrl: text('product_url').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  lastSyncedAt: integer('last_synced_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  ...timestamps,
})

export const siteSettings = sqliteTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  ...timestamps,
})

export const gigSetlistItems = sqliteTable(
  'gig_setlist_items',
  {
    id: text('id').primaryKey(),
    gigId: text('gig_id')
      .notNull()
      .references(() => gigs.id, { onDelete: 'cascade' }),
    songId: text('song_id')
      .references(() => songs.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    artist: text('artist'),
    isOriginal: integer('is_original', { mode: 'boolean' }).notNull().default(false),
    setName: text('set_name').notNull().default('Set 1'),
    notes: text('notes'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('gig_setlist_items_gig_id_idx').on(table.gigId),
    index('gig_setlist_items_song_id_idx').on(table.songId),
  ],
)

export const gigGalleryItems = sqliteTable(
  'gig_gallery_items',
  {
    id: text('id').primaryKey(),
    gigId: text('gig_id')
      .notNull()
      .references(() => gigs.id, { onDelete: 'cascade' }),
    galleryItemId: text('gallery_item_id')
      .notNull()
      .references(() => galleryItems.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex('gig_gallery_items_gig_item_unique').on(table.gigId, table.galleryItemId),
    index('gig_gallery_items_gig_sort_idx').on(table.gigId, table.sortOrder),
    index('gig_gallery_items_item_idx').on(table.galleryItemId),
  ],
)

export const gigVideos = sqliteTable(
  'gig_videos',
  {
    id: text('id').primaryKey(),
    gigId: text('gig_id')
      .notNull()
      .references(() => gigs.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex('gig_videos_gig_video_unique').on(table.gigId, table.videoId),
    index('gig_videos_gig_sort_idx').on(table.gigId, table.sortOrder),
    index('gig_videos_video_idx').on(table.videoId),
  ],
)

export const voiceMemos = sqliteTable('voice_memos', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  audioUrl: text('audio_url').notNull(),
  duration: integer('duration').notNull().default(0),
  key: text('key'),
  bpm: integer('bpm'),
  tags: text('tags'),
  notes: text('notes'),
  recordedBy: text('recorded_by'),
  linkedSongId: text('linked_song_id').references(() => songs.id, { onDelete: 'set null' }),
  ...timestamps,
})

export const fanSubmissions = sqliteTable('fan_submissions', {
  id: text('id').primaryKey(),
  mediaUrl: text('media_url').notNull(),
  caption: text('caption'),
  location: text('location'),
  takenWhen: text('taken_when'),
  uploaderEmail: text('uploader_email').notNull(),
  uploaderName: text('uploader_name'),
  status: text('status', { enum: ['pending', 'approved', 'rejected'] })
    .notNull()
    .default('pending'),
  rotation: integer('rotation').default(0),
  fastenerType: text('fastener_type', { enum: ['pin', 'tape', 'paperclip'] }).default('pin'),
  pinColor: text('pin_color').default('random'),
  isMachineFan: integer('is_machine_fan', { mode: 'boolean' }).notNull().default(false),
  reviewedAt: integer('reviewed_at', { mode: 'timestamp_ms' }),
  ...timestamps,
})

export const bannedEmails = sqliteTable(
  'banned_emails',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    reason: text('reason'),
    bannedBy: text('banned_by'),
    bannedAt: integer('banned_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    ...timestamps,
  },
  (table) => [uniqueIndex('banned_emails_email_idx').on(table.email)],
)

export const epkDocuments = sqliteTable('epk_documents', {
  id: text('id').primaryKey(),
  titleSv: text('title_sv').notNull(),
  titleEn: text('title_en'),
  descriptionSv: text('description_sv'),
  descriptionEn: text('description_en'),
  fileUrl: text('file_url').notNull(),
  fileType: text('file_type').notNull().default('pdf'),
  fileSize: text('file_size'),
  category: text('category').default('poster'),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  ...timestamps,
})

export const videoCategories = sqliteTable(
  'video_categories',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    nameSv: text('name_sv').notNull(),
    nameEn: text('name_en').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('video_categories_slug_unique').on(table.slug),
    index('video_categories_sort_order_idx').on(table.sortOrder),
  ],
)

export const videos = sqliteTable(
  'videos',
  {
    id: text('id').primaryKey(),
    youtubeId: text('youtube_id').notNull().unique(),
    categoryId: text('category_id').references(() => videoCategories.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    descriptionEn: text('description_en'),
    url: text('url').notNull(),
    thumbnailUrl: text('thumbnail_url'),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    youtubeViewCount: integer('youtube_view_count'),
    youtubeLikeCount: integer('youtube_like_count'),
    youtubeCommentCount: integer('youtube_comment_count'),
    youtubeStatsSyncedAt: integer('youtube_stats_synced_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (table) => [
    index('videos_category_id_idx').on(table.categoryId),
  ],
)

export const analyticsEvents = sqliteTable(
  'analytics_events',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull().default('pageview'),
    path: text('path').notNull().default('/'),
    visitorHash: text('visitor_hash').notNull(),
    referrer: text('referrer'),
    campaign: text('campaign'),
    country: text('country'),
    city: text('city'),
    deviceType: text('device_type'),
    os: text('os'),
    browser: text('browser'),
    locale: text('locale').default('sv'),
    targetId: text('target_id'),
    targetLabel: text('target_label'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    index('idx_analytics_created_at').on(table.createdAt),
    index('idx_analytics_event_type').on(table.eventType),
  ],
)

export const rateLimitEntries = sqliteTable(
  'rate_limit_entries',
  {
    key: text('key').primaryKey(),
    scope: text('scope').notNull(),
    count: integer('count').notNull().default(1),
    windowStart: integer('window_start').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [index('idx_rate_limit_expires_at').on(table.expiresAt)],
)

export const mediaAssets = sqliteTable(
  'media_assets',
  {
    id: text('id').primaryKey(),
    storageProvider: text('storage_provider').notNull(),
    storeNamespace: text('store_namespace').notNull().default(''),
    objectKey: text('object_key').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    classification: text('classification').notNull().default('MANAGED_STORAGE'),
    originalFilename: text('original_filename'),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    detectedMediaType: text('detected_media_type'),
    sizeBytes: integer('size_bytes'),
    sha256: text('sha256'),
    width: integer('width'),
    height: integer('height'),
    durationSeconds: integer('duration_seconds'),
    lifecycleStatus: text('lifecycle_status').notNull().default('PENDING_UPLOAD'),
    verificationStatus: text('verification_status').notNull().default('UNVERIFIED'),
    isProtected: integer('is_protected', { mode: 'boolean' }).notNull().default(false),
    protectionReason: text('protection_reason'),
    uploadOperationId: text('upload_operation_id'),
    lastVerifiedAt: integer('last_verified_at', { mode: 'timestamp_ms' }),
    unreferencedSince: integer('unreferenced_since', { mode: 'timestamp_ms' }),
    retentionEligibleAt: integer('retention_eligible_at', { mode: 'timestamp_ms' }),
    adminNote: text('admin_note'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('media_assets_identity_unique').on(
      table.storageProvider,
      table.storeNamespace,
      table.objectKey,
    ),
    uniqueIndex('media_assets_upload_op_unique').on(table.uploadOperationId),
    index('media_assets_canonical_url_idx').on(table.canonicalUrl),
    index('media_assets_sha256_idx').on(table.sha256),
    index('media_assets_lifecycle_status_idx').on(table.lifecycleStatus),
    index('media_assets_retention_eligible_idx').on(table.retentionEligibleAt),
  ],
)

export const mediaReferences = sqliteTable(
  'media_references',
  {
    id: text('id').primaryKey(),
    mediaAssetId: text('media_asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    fieldName: text('field_name').notNull(),
    locale: text('locale').notNull().default(''),
    referenceKind: text('reference_kind').notNull().default('direct'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('media_references_unique').on(
      table.mediaAssetId,
      table.entityType,
      table.entityId,
      table.fieldName,
      table.locale,
    ),
    index('media_references_asset_idx').on(table.mediaAssetId),
    index('media_references_entity_idx').on(table.entityType, table.entityId),
  ],
)

export const bandMilestones = sqliteTable(
  'band_milestones',
  {
    id: text('id').primaryKey(),
    milestoneKey: text('milestone_key').notNull(),
    category: text('category').notNull(),
    thresholdOrYear: integer('threshold_or_year').notNull(),
    subjectId: text('subject_id'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    deliveryStatus: text('delivery_status').notNull(),
    statusReason: text('status_reason'),
    evaluatedDate: text('evaluated_date').notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    lastAttemptedAt: integer('last_attempted_at', { mode: 'timestamp_ms' }),
    deliveredAt: integer('delivered_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('band_milestones_key_unique').on(table.milestoneKey),
    index('band_milestones_status_idx').on(table.deliveryStatus),
    index('band_milestones_category_idx').on(table.category),
  ],
)

export const scheduledJobRuns = sqliteTable(
  'scheduled_job_runs',
  {
    id: text('id').primaryKey(),
    jobKey: text('job_key').notNull(),
    trigger: text('trigger').notNull(),
    triggeredBy: text('triggered_by'),
    status: text('status').notNull(),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
    finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
    durationMs: integer('duration_ms'),
    summarySv: text('summary_sv'),
    countersJson: text('counters_json'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    leaseOwnerId: text('lease_owner_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    index('scheduled_job_runs_job_started_idx').on(table.jobKey, table.startedAt),
    index('scheduled_job_runs_status_started_idx').on(table.status, table.startedAt),
    index('scheduled_job_runs_started_at_idx').on(table.startedAt),
  ],
)

export const scheduledJobLocks = sqliteTable(
  'scheduled_job_locks',
  {
    jobKey: text('job_key').primaryKey(),
    ownerId: text('owner_id').notNull(),
    trigger: text('trigger').notNull(),
    acquiredAt: integer('acquired_at', { mode: 'timestamp_ms' }).notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scheduled_job_locks_expires_idx').on(table.expiresAt),
  ],
)

export const scheduledJobOccurrences = sqliteTable(
  'scheduled_job_occurrences',
  {
    id: text('id').primaryKey(),
    occurrenceKey: text('occurrence_key').notNull(),
    jobKey: text('job_key').notNull(),
    occurrenceDate: text('occurrence_date').notNull(),
    status: text('status').notNull(),
    activeRunId: text('active_run_id'),
    activeOwnerId: text('active_owner_id'),
    attemptCount: integer('attempt_count').notNull().default(1),
    lastRunStatus: text('last_run_status'),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('scheduled_job_occurrences_key_unique').on(table.occurrenceKey),
    index('scheduled_job_occurrences_job_date_idx').on(table.jobKey, table.occurrenceDate),
    index('scheduled_job_occurrences_status_idx').on(table.status),
  ],
)

export const scheduledReportDeliveries = sqliteTable(
  'scheduled_report_deliveries',
  {
    id: text('id').primaryKey(),
    deliveryKey: text('delivery_key').notNull(),
    jobKey: text('job_key').notNull(),
    reportType: text('report_type').notNull(),
    schedulePeriodKey: text('schedule_period_key').notNull(),
    rangeKey: text('range_key').notNull(),
    destinationFingerprint: text('destination_fingerprint').notNull(),
    deliveryStatus: text('delivery_status').notNull(),
    statusReason: text('status_reason'),
    attemptCount: integer('attempt_count').notNull().default(0),
    lastAttemptedAt: integer('last_attempted_at', { mode: 'timestamp_ms' }),
    deliveredAt: integer('delivered_at', { mode: 'timestamp_ms' }),
    runId: text('run_id'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('scheduled_report_deliveries_key_unique').on(table.deliveryKey),
    index('scheduled_report_deliveries_status_idx').on(table.deliveryStatus),
    index('scheduled_report_deliveries_period_idx').on(table.schedulePeriodKey),
  ],
)


export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}))

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}))

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}))

export const gigsRelations = relations(gigs, ({ many }) => ({
  setlistItems: many(gigSetlistItems),
  galleryLinks: many(gigGalleryItems),
  videoLinks: many(gigVideos),
}))

export const gigGalleryItemsRelations = relations(gigGalleryItems, ({ one }) => ({
  gig: one(gigs, {
    fields: [gigGalleryItems.gigId],
    references: [gigs.id],
  }),
  galleryItem: one(galleryItems, {
    fields: [gigGalleryItems.galleryItemId],
    references: [galleryItems.id],
  }),
}))

export const gigVideosRelations = relations(gigVideos, ({ one }) => ({
  gig: one(gigs, {
    fields: [gigVideos.gigId],
    references: [gigs.id],
  }),
  video: one(videos, {
    fields: [gigVideos.videoId],
    references: [videos.id],
  }),
}))

export const gigSetlistItemsRelations = relations(gigSetlistItems, ({ one }) => ({
  gig: one(gigs, {
    fields: [gigSetlistItems.gigId],
    references: [gigs.id],
  }),
  song: one(songs, {
    fields: [gigSetlistItems.songId],
    references: [songs.id],
  }),
}))

export const voiceMemosRelations = relations(voiceMemos, ({ one }) => ({
  linkedSong: one(songs, {
    fields: [voiceMemos.linkedSongId],
    references: [songs.id],
  }),
}))

export const songsRelations = relations(songs, ({ many }) => ({
  gigSetlistItems: many(gigSetlistItems),
  voiceMemos: many(voiceMemos),
}))

export const galleryCategoriesRelations = relations(galleryCategories, ({ many }) => ({
  items: many(galleryItems),
}))

export const galleryItemsRelations = relations(galleryItems, ({ one, many }) => ({
  subcategory: one(galleryCategories, {
    fields: [galleryItems.subcategoryId],
    references: [galleryCategories.id],
  }),
  gigLinks: many(gigGalleryItems),
}))

export const videoCategoriesRelations = relations(videoCategories, ({ many }) => ({
  videos: many(videos),
}))

export const videosRelations = relations(videos, ({ one, many }) => ({
  category: one(videoCategories, {
    fields: [videos.categoryId],
    references: [videoCategories.id],
  }),
  gigLinks: many(gigVideos),
}))

export const mediaAssetsRelations = relations(mediaAssets, ({ many }) => ({
  references: many(mediaReferences),
}))

export const mediaReferencesRelations = relations(mediaReferences, ({ one }) => ({
  asset: one(mediaAssets, {
    fields: [mediaReferences.mediaAssetId],
    references: [mediaAssets.id],
  }),
}))