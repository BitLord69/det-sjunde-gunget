import type {
  admins,
  bandMembers,
  bannedEmails,
  epkDocuments,
  fanSubmissions,
  galleryCategories,
  galleryItems,
  gigs,
  messages,
  newsPosts,
  setlistItems,
  socialHashtags,
  songs,
  videoCategories,
  videos,
  voiceMemos,
} from '~~/server/db/schema'

export type Gig = typeof gigs.$inferSelect & {
  setlistItems?: (typeof setlistItems.$inferSelect)[]
}

export type Song = typeof songs.$inferSelect

export type GalleryCategory = typeof galleryCategories.$inferSelect

export type GalleryItem = typeof galleryItems.$inferSelect

export type VideoCategory = typeof videoCategories.$inferSelect

export type VideoItem = typeof videos.$inferSelect

export type BandMember = typeof bandMembers.$inferSelect

export type NewsPost = typeof newsPosts.$inferSelect

export type SetlistItem = typeof setlistItems.$inferSelect

export type SocialHashtag = typeof socialHashtags.$inferSelect

export type ContactMessage = typeof messages.$inferSelect

export type FanSubmission = typeof fanSubmissions.$inferSelect

export type BannedEmail = typeof bannedEmails.$inferSelect

export type VoiceMemo = typeof voiceMemos.$inferSelect

export type EpkDocument = typeof epkDocuments.$inferSelect

export type AdminAccountItem = Omit<typeof admins.$inferSelect, 'passwordHash'> & {
  linkedProviders?: string[]
  oauthProviders?: string[]
  hasPassword?: boolean
  hasOAuth?: boolean
}

export interface SocialBroadcastOutcome {
  success?: boolean
  message?: string
  facebook?: { id?: string; success?: boolean; error?: string } | null
  instagram?: { id?: string; success?: boolean; error?: string } | null
}

export interface SocialShareItem {
  id: string
  title?: string | null
  titleSv?: string | null
  venue?: string | null
  city?: string | null
  date?: number | string | Date | null
  notes?: string | null
  notesSv?: string | null
  bodySv?: string | null
  captionSv?: string | null
  description?: string | null
  ticketUrl?: string | null
  originalArtist?: string | null
  isOriginal?: boolean | null
  url?: string | null
  mediaUrl?: string | null
  thumbnailUrl?: string | null
}

export interface YouTubeOEmbedData {
  videoId: string
  videoUrl: string
  title: string
  authorName: string
  thumbnailUrl: string
  embedUrl: string
}

export interface GigsApiResponse {
  upcoming: Gig[]
  past: Gig[]
  all: Gig[]
}

export interface MerchProduct {
  id: string
  name: string
  typeSv: string
  typeEn: string
  categorySv: string
  categoryEn: string
  price: string
  image: string
  url: string
}
