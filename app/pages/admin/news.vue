<script setup lang="ts">
import type { GalleryItem, NewsPost } from '~/types'

interface NewsHashtag {
  id: string
  tag: string
  category?: string | null
  isActive?: boolean | null
}

interface ShareNewsItem {
  id: string
  title: string
  notes: string
  imageUrl?: string
}

definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Nyheter & Inlägg | Det 7:e Gunget Admin',
})

const { showToast } = useAdminToast()
const { isUploading, uploadProgress, uploadAdminFile } = useAdminUpload()
const { translateField, isFieldTranslating } = useTranslation()

const uploadCoverImage = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const url = await uploadAdminFile(file)
    form.coverImageUrl = url
    showToast('✓ Omslagsbild uppladdad!')
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Uppladdning misslyckades'
    showToast(`⚠️ ${msg}`)
  } finally {
    input.value = ''
  }
}

const isGeneratingAi = ref(false)
const includeBandInAi = ref(false)
const aiCustomHint = ref('')

const generateNewsAiImage = async () => {
  if (isGeneratingAi.value) return
  if (!form.titleSv.trim() && !form.bodySv.trim() && !aiCustomHint.value.trim()) {
    showToast('⚠️ Skriv åtminstone en rubrik eller text först så AI:n vet vad bilden ska föreställa!')
    return
  }
  isGeneratingAi.value = true
  try {
    const res = await $fetch<{ success: boolean; imageUrl: string }>('/api/admin/news/generate-image-ai', {
      method: 'POST',
      body: {
        title: form.titleSv,
        body: form.bodySv,
        includeBand: includeBandInAi.value,
        customHint: aiCustomHint.value,
      },
    })
    if (res.imageUrl) {
      form.coverImageUrl = res.imageUrl
      showToast('✨ Nyhetsbild genererad och sparad!')
    }
  } catch (err: unknown) {
    const errObj = err as { data?: { message?: string }; message?: string } | null
    showToast(`⚠️ ${errObj?.data?.message || errObj?.message || 'Kunde inte generera AI-bild'}`)
  } finally {
    isGeneratingAi.value = false
  }
}

const { data: newsList, refresh: refreshNews } = await useFetch<NewsPost[]>('/api/admin/news', {
  default: () => [],
})
const { data: hashtagsData } = useFetch<NewsHashtag[]>('/api/admin/hashtags', { default: () => [], lazy: true })
const { data: galleryData } = useFetch<GalleryItem[]>('/api/gallery', { default: () => [], lazy: true })

const allHashtags = computed<NewsHashtag[]>(() => (Array.isArray(hashtagsData.value) ? hashtagsData.value : []))
const availableNewsTags = computed(() => {
  return allHashtags.value.filter((t) => {
    if (!t?.isActive || !t?.category) return false
    if (t.category === 'all') return true
    return t.category.split(',').map((s: string) => s.trim()).includes('news')
  })
})

const editingId = ref<string | null>(null)
const isSaving = ref(false)
const selectedNewsTags = ref<string[]>([])
const shareModalOpen = ref(false)
const selectedShareItem = ref<ShareNewsItem | null>(null)

const form = reactive({
  id: '',
  titleSv: '',
  titleEn: '',
  bodySv: '',
  bodyEn: '',
  coverImageUrl: '',
  isPublished: true,
  publishedAtInput: '',
  postToSocials: false,
})

const { isDirty: isFormDirty, markClean: markNewsClean } = useFormDirty(
  () => form,
  computed(() => editingId.value !== null),
)
const isScheduledForm = computed(() => {
  if (!form.isPublished || !form.publishedAtInput) return false
  const ts = new Date(form.publishedAtInput).getTime()
  return !Number.isNaN(ts) && ts > Date.now()
})

const isPostScheduled = (post: NewsPost) => {
  if (!post.publishedAt) return false
  const ts = new Date(post.publishedAt).getTime()
  return !Number.isNaN(ts) && ts > Date.now()
}

const toDatetimeLocal = (raw: Date | number | string | null | undefined) => {
  const d = raw ? new Date(raw) : new Date()
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const resetForm = () => {
  form.id = ''
  form.titleSv = ''
  form.titleEn = ''
  form.bodySv = ''
  form.bodyEn = ''
  form.coverImageUrl = ''
  form.isPublished = true
  form.publishedAtInput = toDatetimeLocal(new Date())
  form.postToSocials = false
  selectedNewsTags.value = availableNewsTags.value.map((t) => t.tag)
}

const openAddNews = () => {
  if (isFormDirty.value) {
    const ok = confirm('⚠️ Du har osparade ändringar i nyhetsformuläret.\n\nVill du avbryta och börja på ett nytt inlägg istället?')
    if (!ok) return
  }
  resetForm()
  markNewsClean()
  editingId.value = 'new'
}

const openEditNews = (post: NewsPost) => {
  if (isFormDirty.value && editingId.value !== post.id) {
    const ok = confirm('⚠️ Du har osparade ändringar i nyhetsformuläret.\n\nVill du avbryta och redigera detta inlägg istället?')
    if (!ok) return
  }
  form.id = post.id
  form.titleSv = post.titleSv || ''
  form.titleEn = post.titleEn || ''
  form.bodySv = post.bodySv || ''
  form.bodyEn = post.bodyEn || ''
  form.coverImageUrl = post.coverImageUrl || ''
  form.isPublished = Boolean(post.publishedAt)
  form.publishedAtInput = toDatetimeLocal(post.publishedAt || post.createdAt || new Date())
  form.postToSocials = false
  selectedNewsTags.value = availableNewsTags.value.map((t) => t.tag)
  markNewsClean()
  editingId.value = post.id
}

const cancelEdit = () => {
  if (isFormDirty.value) {
    const ok = confirm('Är du säker på att du vill avbryta och slänga osparade ändringar?')
    if (!ok) return
  }
  editingId.value = null
}

const discardForm = () => {
  editingId.value = null
}

const toggleTag = (tag: string) => {
  if (selectedNewsTags.value.includes(tag)) {
    selectedNewsTags.value = selectedNewsTags.value.filter((t) => t !== tag)
  } else {
    selectedNewsTags.value.push(tag)
  }
}

const saveNews = async () => {
  if (!form.titleSv.trim() || !form.bodySv.trim()) {
    showToast('⚠️ Svensk rubrik och brödtext måste fyllas i.')
    return
  }

  isSaving.value = true
  try {
    const res = await $fetch<{ success: boolean; id: string; social?: { success: boolean; message?: string } }>('/api/admin/news', {
      method: 'POST',
      body: {
        id: form.id || undefined,
        titleSv: form.titleSv,
        titleEn: form.titleEn,
        bodySv: form.bodySv,
        bodyEn: form.bodyEn,
        coverImageUrl: form.coverImageUrl,
        isPublished: form.isPublished,
        publishedAt: form.isPublished && form.publishedAtInput ? new Date(form.publishedAtInput).toISOString() : null,
        postToSocials: form.postToSocials,
        hashtags: selectedNewsTags.value,
      },
    })

    editingId.value = null
    await refreshNews()

    if (res?.social) {
      showToast(
        res.social.success
          ? `✓ Nyhetsinlägget sparades! 📱 ${res.social.message || 'Delat!'}`
          : `⚠️ Inlägget sparades, men social delning misslyckades: ${res.social.message || 'Fel'}`,
      )
    } else {
      showToast('✓ Nyhetsinlägget sparades!')
    }
  } catch (err: unknown) {
    const e = err as { data?: { message?: string }; message?: string }
    showToast(`⚠️ Kunde inte spara: ${e?.data?.message || e?.message || 'Okänt fel'}`)
  } finally {
    isSaving.value = false
  }
}

const deleteNews = async (post: NewsPost) => {
  if (!confirm(`Vill du radera nyhetsinlägget "${post.titleSv}"?`)) return
  try {
    await $fetch(`/api/admin/news?id=${encodeURIComponent(post.id)}`, { method: 'DELETE' })
    await refreshNews()
    showToast('✓ Nyhetsinlägget raderades.')
  } catch (err: unknown) {
    const e = err as { data?: { message?: string }; message?: string }
    showToast(`⚠️ Kunde inte radera: ${e?.data?.message || e?.message || 'Fel'}`)
  }
}

const openShareNews = (post: NewsPost) => {
  selectedShareItem.value = {
    id: post.id,
    title: post.titleSv,
    notes: post.bodySv,
    imageUrl: post.coverImageUrl || undefined,
  }
  shareModalOpen.value = true
}

const onSocialPublished = (social: { message?: string }) => {
  showToast(`✓ ${social?.message || 'Inlägget publicerades!'}`)
}

const formatDate = (raw: Date | number | string | null | undefined) => {
  if (!raw) return 'Utkast (opublicerad)'
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return 'Utkast'
  return d.toLocaleDateString('sv-SE', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-12 lg:px-10 space-y-6 font-sans">
    <AdminNavBar :dirty="isFormDirty" @discard="discardForm" />

    <!-- Header -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-primary/20 pb-4">
      <div>
        <div class="flex items-center gap-2">
          <h1 class="text-2xl sm:text-3xl font-heading font-bold text-primary">
            Nyheter &amp; Banduppdateringar
          </h1>
          <AdminHelpTooltip
            title="Nyheter & Svepbar Hero"
            summary="Publicera eller schemalägg nyhetsinlägg som visas i den svepbara Nyhets-heron på startsidan (senaste 5 inläggen) och på /news."
            section-id="sec-admin-news"
          />
        </div>
        <p class="text-xs sm:text-sm text-base-content/70 mt-1">
          De 5 senaste publicerade inläggen syns automatiskt i nyhetskarusellen på startsidan.
        </p>
      </div>

      <div class="flex items-center gap-2">
        <NuxtLink to="/news" target="_blank" class="btn btn-outline btn-sm rounded-xl font-bold">
          Visa /news ↗
        </NuxtLink>
        <button type="button" class="btn btn-primary btn-sm rounded-xl font-bold px-4 cursor-pointer" @click="openAddNews">
          + Nytt inlägg
        </button>
      </div>
    </div>

    <!-- Create / Edit Form -->
    <div v-if="editingId !== null" class="stage-card p-5 sm:p-7 rounded-2xl border border-primary/35 shadow-xl space-y-5 bg-base-200/60">
      <div class="flex items-center justify-between border-b border-primary/15 pb-3">
        <h2 class="font-heading text-xl font-bold text-primary">
          {{ editingId === 'new' ? 'Skapa nytt nyhetsinlägg' : 'Redigera nyhetsinlägg' }}
        </h2>
        <button type="button" class="btn btn-ghost btn-xs" @click="cancelEdit">
          ✕ Avbryt
        </button>
      </div>

      <div class="grid md:grid-cols-2 gap-4">
        <div>
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Rubrik (Svenska) *</label>
          <input
            v-model="form.titleSv"
            type="text"
            placeholder="T.ex. Ny singel ute nu – lyssna i Jukeboxen!"
            class="input input-bordered input-sm w-full bg-base-100"
          >
        </div>
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="block text-xs font-bold uppercase tracking-wider text-secondary">Rubrik (Engelska)</label>
            <button
              type="button"
              class="btn btn-ghost btn-xs text-[11px] text-primary"
              :disabled="isFieldTranslating('newsTitleEn')"
              @click="translateField(form.titleSv, (val) => form.titleEn = val, 'newsTitleEn')"
            >
              {{ isFieldTranslating('newsTitleEn') ? '⏳ Översätter...' : '✨ Översätt (Sv → En)' }}
            </button>
          </div>
          <input
            v-model="form.titleEn"
            type="text"
            placeholder="Valfri engelsk översättning..."
            class="input input-bordered input-sm w-full bg-base-100"
          >
        </div>
      </div>

      <div class="grid md:grid-cols-2 gap-4">
        <div>
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Brödtext (Svenska) *</label>
          <textarea
            v-model="form.bodySv"
            rows="5"
            placeholder="Skriv nyhetsinlägget här..."
            class="textarea textarea-bordered textarea-sm w-full bg-base-100 leading-relaxed"
          />
        </div>
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="block text-xs font-bold uppercase tracking-wider text-secondary">Brödtext (Engelska)</label>
            <button
              type="button"
              class="btn btn-ghost btn-xs text-[11px] text-primary"
              :disabled="isFieldTranslating('newsBodyEn')"
              @click="translateField(form.bodySv, (val) => form.bodyEn = val, 'newsBodyEn')"
            >
              {{ isFieldTranslating('newsBodyEn') ? '⏳ Översätter...' : '✨ Översätt (Sv → En)' }}
            </button>
          </div>
          <textarea
            v-model="form.bodyEn"
            rows="5"
            placeholder="Valfri engelsk brödtext..."
            class="textarea textarea-bordered textarea-sm w-full bg-base-100 leading-relaxed"
          />
        </div>
      </div>

      <!-- Cover image URL, direct upload, or quick gallery pick -->
      <div class="grid md:grid-cols-2 gap-4 items-end">
        <div>
          <div class="flex items-center justify-between mb-1">
            <label class="block text-xs font-bold uppercase tracking-wider text-secondary">Omslagsbild (URL eller ladda upp)</label>
            <label class="btn btn-outline btn-primary btn-xs rounded-lg cursor-pointer">
              <span>{{ isUploading ? `⏳ ${uploadProgress}%` : '📁 Ladda upp bild' }}</span>
              <input type="file" accept="image/*" class="hidden" :disabled="isUploading" @change="uploadCoverImage">
            </label>
          </div>
          <input
            v-model="form.coverImageUrl"
            type="text"
            placeholder="/media/... eller https://..."
            class="input input-bordered input-sm w-full bg-base-100"
          >
        </div>
        <div>
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Eller välj från Galleriet</label>
          <select
            :value="form.coverImageUrl"
            class="select select-bordered select-sm w-full bg-base-100"
            @change="form.coverImageUrl = ($event.target as HTMLSelectElement).value"
          >
            <option value="">-- Välj galleribild (valfritt) --</option>
            <option
              v-for="gal in galleryData || []"
              :key="gal.id"
              :value="gal.mediaUrl"
            >
              {{ gal.captionSv || gal.mediaUrl }}
            </option>
          </select>
        </div>
      </div>

      <!-- AI News Image Generator + Preview -->
      <div class="p-3.5 rounded-xl bg-base-100/70 border border-primary/20 space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div class="space-y-0.5">
            <span class="text-xs font-bold text-primary flex items-center gap-1.5">
              <span>🤖</span>
              <span>AI-bildgenerator utifrån nyhetstexten</span>
            </span>
            <p class="text-[11px] text-base-content/65">
              Skapar automatiskt en 70-tals blues/rock-bild anpassad efter din rubrik och text.
            </p>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-xs sm:btn-sm rounded-full font-bold gap-1.5 cursor-pointer flex-shrink-0"
            :disabled="isGeneratingAi"
            @click="generateNewsAiImage"
          >
            <span v-if="isGeneratingAi" class="loading loading-spinner loading-xs" />
            <span v-else>✨</span>
            <span>{{ isGeneratingAi ? 'Genererar bild...' : 'Skapa AI-bild' }}</span>
          </button>
        </div>

        <div class="flex flex-col sm:flex-row sm:items-center gap-3">
          <label class="flex items-center gap-2 cursor-pointer text-xs text-base-content/85 flex-shrink-0">
            <input v-model="includeBandInAi" type="checkbox" class="checkbox checkbox-primary checkbox-xs">
            <span>🎸 Inkludera bandet (4 medlemmar)</span>
          </label>
          <input
            v-model="aiCustomHint"
            type="text"
            placeholder="Valfri extra ledtråd (t.ex. 'regnig kväll utanför skivbutik')..."
            class="input input-bordered input-xs w-full bg-base-200/70"
          >
        </div>

        <div v-if="isGeneratingAi" class="skeleton h-36 w-full rounded-xl" />
        <div v-else-if="form.coverImageUrl" class="relative h-36 rounded-xl overflow-hidden border border-primary/25 bg-base-300/60">
          <img :src="form.coverImageUrl" alt="Förhandsvisning av omslagsbild" class="w-full h-full object-cover">
          <button
            type="button"
            class="btn btn-circle btn-xs bg-neutral/80 text-neutral-content border-0 absolute top-2 right-2 cursor-pointer"
            title="Rensa bild"
            @click="form.coverImageUrl = ''"
          >
            ✕
          </button>
        </div>
      </div>

      <!-- Publish Settings -->
      <div class="grid sm:grid-cols-2 gap-4 pt-2 border-t border-primary/15">
        <label class="flex items-center gap-3 cursor-pointer p-3 rounded-xl bg-base-100/70 border border-primary/15">
          <input v-model="form.isPublished" type="checkbox" class="toggle toggle-primary toggle-sm">
          <div>
            <span class="font-bold text-sm block">Publicerad på hemsidan</span>
            <span class="text-[11px] text-base-content/65">Avmarkera för att spara som dolt utkast.</span>
          </div>
        </label>

        <div v-if="form.isPublished">
          <label class="block text-xs font-bold uppercase tracking-wider text-secondary mb-1">Publiceringsdatum &amp; tid (valfritt i framtiden)</label>
          <input
            v-model="form.publishedAtInput"
            type="datetime-local"
            class="input input-bordered input-sm w-full bg-base-100"
          >
          <p class="text-[11px] text-base-content/65 mt-1">
            {{ isScheduledForm ? '⏰ Schemalagd: visas automatiskt på startsidan & /news först vid vald tidpunkt.' : 'Välj ett framtida datum & klockslag för att schemalägga publiceringen.' }}
          </p>
        </div>
      </div>

      <!-- Social Cross-post -->
      <div v-if="form.isPublished" class="p-4 rounded-xl bg-base-100/70 border border-primary/15 space-y-3">
        <div v-if="isScheduledForm" class="text-xs text-warning font-semibold">
          ⏰ Inlägget är schemalagt i framtiden — autopostning till Facebook/Instagram körs inte i förväg. Använd <strong>Dela</strong>-knappen när inlägget har släppts!
        </div>
        <label v-else class="flex items-center gap-3 cursor-pointer">
          <input v-model="form.postToSocials" type="checkbox" class="toggle toggle-secondary toggle-sm">
          <span class="font-bold text-sm">📱 Posta även automatiskt till Facebook &amp; Instagram</span>
        </label>
        <div v-if="!isScheduledForm && form.postToSocials && availableNewsTags.length > 0" class="flex flex-wrap gap-1.5 pt-1">
          <button
            v-for="tag in availableNewsTags"
            :key="tag.id"
            type="button"
            class="badge badge-sm cursor-pointer font-mono transition-all"
            :class="selectedNewsTags.includes(tag.tag) ? 'badge-primary font-bold' : 'badge-ghost opacity-60'"
            @click="toggleTag(tag.tag)"
          >
            {{ tag.tag }}
          </button>
        </div>
      </div>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-ghost btn-sm rounded-xl" @click="cancelEdit">
          Avbryt
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm rounded-xl font-bold px-6 cursor-pointer"
          :disabled="isSaving"
          @click="saveNews"
        >
          {{ isSaving ? 'Sparar...' : 'Spara inlägg' }}
        </button>
      </div>
    </div>

    <!-- Empty State -->
    <div v-if="(newsList || []).length === 0" class="stage-card p-10 rounded-2xl text-center border border-dashed border-primary/30 space-y-3">
      <span class="text-4xl block">📰</span>
      <h2 class="font-heading text-xl text-primary font-bold">Inga nyhetsinlägg ännu</h2>
      <p class="text-sm text-base-content/70 max-w-md mx-auto">
        Klicka på "+ Nytt inlägg" för att publicera bandets första nyhet till startsidans nyhetskarusell och /news.
      </p>
    </div>

    <!-- Posts List -->
    <div v-else class="grid md:grid-cols-2 gap-5">
      <div
        v-for="post in newsList"
        :key="post.id"
        class="stage-card p-5 rounded-2xl border flex flex-col justify-between gap-4"
        :class="post.publishedAt ? 'border-primary/25' : 'border-base-content/20 opacity-85'"
      >
        <div class="space-y-3">
          <div v-if="post.coverImageUrl" class="h-40 rounded-xl overflow-hidden bg-base-300/60 border border-primary/15">
            <NuxtImg :src="post.coverImageUrl" :alt="post.titleSv" width="600" height="320" loading="lazy" class="w-full h-full object-cover" />
          </div>

          <div class="flex items-center justify-between gap-2 text-xs font-mono">
            <span
              class="badge badge-xs font-bold"
              :class="!post.publishedAt ? 'badge-ghost' : isPostScheduled(post) ? 'badge-warning' : 'badge-success'"
            >
              {{ !post.publishedAt ? 'Utkast' : isPostScheduled(post) ? '⏰ Schemalagd' : 'Publicerad' }}
            </span>
            <span class="text-base-content/60">{{ formatDate(post.publishedAt) }}</span>
          </div>

          <h3 class="font-heading text-xl font-bold text-primary leading-snug">
            {{ post.titleSv }}
          </h3>
          <p class="text-xs sm:text-sm text-base-content/80 whitespace-pre-line line-clamp-4">
            {{ post.bodySv }}
          </p>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-base-content/10">
          <button
            type="button"
            class="btn btn-xs btn-outline btn-secondary rounded-lg cursor-pointer"
            @click="openShareNews(post)"
          >
            Dela
          </button>
          <button
            type="button"
            class="btn btn-xs btn-outline btn-primary rounded-lg cursor-pointer"
            @click="openEditNews(post)"
          >
            Redigera
          </button>
          <button
            type="button"
            class="btn btn-xs btn-outline btn-error rounded-lg cursor-pointer"
            @click="deleteNews(post)"
          >
            Ta bort
          </button>
        </div>
      </div>
    </div>

    <AdminSocialShareModal
      v-model="shareModalOpen"
      type="news"
      :item="selectedShareItem"
      @published="onSocialPublished"
    />
  </div>
</template>
