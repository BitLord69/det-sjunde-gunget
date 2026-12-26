<script setup lang="ts">
import type { GalleryItem } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()
const { contactEmail } = useSiteSettings()
const { trackPublicEvent } = usePublicAnalytics()

useSeoMeta({
  title: computed(() => `${t('epk.page_title')} | Det 7:e Gunget`),
  description: computed(() => t('epk.page_desc')),
})

const activeTab = ref<'press' | 'rider' | 'hospitality'>('press')
const epkTabOrder: ReadonlyArray<'press' | 'rider' | 'hospitality'> = ['press', 'rider', 'hospitality']
const toastMessage = ref('')

const handleTabKeydown = (event: KeyboardEvent, current: 'press' | 'rider' | 'hospitality') => {
  const idx = epkTabOrder.indexOf(current)
  let nextIdx = -1
  if (event.key === 'ArrowRight') nextIdx = (idx + 1) % epkTabOrder.length
  else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + epkTabOrder.length) % epkTabOrder.length
  else if (event.key === 'Home') nextIdx = 0
  else if (event.key === 'End') nextIdx = epkTabOrder.length - 1
  else return

  event.preventDefault()
  const nextTab = epkTabOrder[nextIdx]!
  activeTab.value = nextTab
  nextTick(() => {
    document.getElementById(`epk-tab-${nextTab}`)?.focus()
  })
}

const showToast = (msg: string) => {
  toastMessage.value = msg
  setTimeout(() => {
    toastMessage.value = ''
  }, 3500)
}

const copyToClipboard = async (text: string, successMsg: string) => {
  if (import.meta.server) return
  try {
    await navigator.clipboard.writeText(text)
    trackPublicEvent('epk_copy_bio', {
      targetId: 'epk-bio',
      targetLabel: successMsg,
    })
    showToast(successMsg)
  } catch {
    showToast('Kunde inte kopiera text automatiskt.')
  }
}

// Press Photos fallback catalog
const defaultPressPhotos = [
  {
    id: 'photo-full-band',
    title: 'Det 7:e Gunget — Fullt band (Liggande)',
    titleEn: 'Det 7:e Gunget — Full Band (Landscape)',
    url: '/media/band/1..7de Gunget photoshoot1 21-6 26-21.jpg',
    resolution: '300 DPI • 3.2 MB',
    orientation: 'Liggande (Landscape)',
  },
  {
    id: 'photo-janis-lead',
    title: 'Janis — Sång & Munspel',
    titleEn: 'Janis — Lead Vocals & Harmonica',
    url: '/media/band/17..7de Gunget photoshoot1 21-6 26-4.jpg',
    resolution: '300 DPI • 3.8 MB',
    orientation: 'Stående (Portrait)',
  },
  {
    id: 'photo-bosse-bass',
    title: 'Bosse — Bas & Sång',
    titleEn: 'Bosse — Bass & Backing Vocals',
    url: '/media/band/19..7de Gunget photoshoot1 21-6 26-5.jpg',
    resolution: '300 DPI • 4.3 MB',
    orientation: 'Stående (Portrait)',
  },
  {
    id: 'photo-marcus-guitar',
    title: 'Marcus — Gitarr & Sång',
    titleEn: 'Marcus — Guitar & Backing Vocals',
    url: '/media/band/2..7de Gunget photoshoot1 21-6 26-20.jpg',
    resolution: '300 DPI • 2.6 MB',
    orientation: 'Stående (Portrait)',
  },
  {
    id: 'photo-jonas-drums',
    title: 'Jonas — Trumset',
    titleEn: 'Jonas — Drums',
    url: '/media/band/10..7de Gunget photoshoot1 21-6 26-16.jpg',
    resolution: '300 DPI • 3.5 MB',
    orientation: 'Stående (Portrait)',
  },
  {
    id: 'photo-rehearsal-vibe',
    title: 'Replokal & Rörglöd',
    titleEn: 'Rehearsal Vibes & Tube Glow',
    url: '/media/band/21..7de Gunget photoshoot1 21-6 26-3.jpg',
    resolution: '300 DPI • 5.3 MB',
    orientation: 'Liggande (Landscape)',
  },
  {
    id: 'photo-live-mood',
    title: 'Det 7:e Gunget — Liveporträtt',
    titleEn: 'Det 7:e Gunget — Live Stage Portrait',
    url: '/media/band/6..7de Gunget photoshoot1 21-6 26-12.jpg',
    resolution: '300 DPI • 2.9 MB',
    orientation: 'Liggande (Landscape)',
  },
]

interface EpkDocument {
  id: string
  titleSv: string
  titleEn?: string | null
  descriptionSv?: string | null
  descriptionEn?: string | null
  fileUrl: string
  fileType?: string | null
  fileSize?: string | null
  category?: string | null
}

// Dynamic EPK resources from database (CMS managed)
const { data: dbEpkPhotos } = await useFetch<GalleryItem[]>('/api/gallery?epk=true')
const { data: dbDocuments } = await useFetch<EpkDocument[]>('/api/epk/documents')

const displayPressPhotos = computed(() => {
  if (dbEpkPhotos.value && dbEpkPhotos.value.length > 0) {
    return dbEpkPhotos.value.map((item) => ({
      id: item.id,
      title: item.epkTitleSv || item.captionSv || 'Det 7:e Gunget',
      titleEn: item.epkTitleEn || item.captionEn || item.epkTitleSv || 'Det 7:e Gunget',
      url: item.mediaUrl,
      resolution: item.epkResolution || '300 DPI • Full upplösning',
      orientation: item.category === 'fan_central' ? 'Fan Central' : 'Officiell pressbild',
    }))
  }
  return defaultPressPhotos
})

// Official Logos
const brandLogos = [
  {
    id: 'logo-full',
    title: 'Officiellt Vintage Cirkulärt Emblem',
    titleEn: 'Official Circular Vintage Emblem',
    url: '/media/brand/Logotyp.webp',
    format: 'High-Res WebP / PNG',
  },
  {
    id: 'logo-mini',
    title: 'Kompakt Logotyp / Badge',
    titleEn: 'Compact Badge Wordmark',
    url: '/media/brand/Logotyp_mini.webp',
    format: 'High-Res WebP / PNG',
  },
]

// 13-Channel List
const channelList = [
  { ch: '01', source: 'Baskagge (Kick)', sourceEn: 'Bass Drum (Kick)', mic: 'Shure Beta 52 / AKG D112', stand: 'Litet bomstativ', standEn: 'Short boom', notes: 'Gate / Punchy sub', notesEn: 'Gate / Punchy sub' },
  { ch: '02', source: 'Virvel (Snare)', sourceEn: 'Snare Top', mic: 'Shure SM57 / Audix i5', stand: 'Litet stativ / klämma', standEn: 'Short stand / clip', notes: 'Snappy attack', notesEn: 'Snappy attack' },
  { ch: '03', source: 'Hi-Hat', sourceEn: 'Hi-Hat', mic: 'Kondensator (C451/SM81)', stand: 'Litet bomstativ', standEn: 'Short boom', notes: 'Rikta bort från virvel', notesEn: 'Point away from snare' },
  { ch: '04', source: 'Hängpuka (Rack Tom)', sourceEn: 'Rack Tom', mic: 'Sennheiser e604 / SM57', stand: 'Sargklämma', standEn: 'Rim clamp', notes: 'Warm resonance', notesEn: 'Warm resonance' },
  { ch: '05', source: 'Golvpuka (Floor Tom)', sourceEn: 'Floor Tom', mic: 'Sennheiser e604 / D112', stand: 'Sargklämma / stativ', standEn: 'Rim clamp / stand', notes: 'Deep low thump', notesEn: 'Deep low thump' },
  { ch: '06', source: 'Overhead L (OH L)', sourceEn: 'Overhead L (OH L)', mic: 'Kondensator (AKG/Røde)', stand: 'Högt bomstativ', standEn: 'Tall boom', notes: 'Stereopar L', notesEn: 'Stereo pair L' },
  { ch: '07', source: 'Overhead R (OH R)', sourceEn: 'Overhead R (OH R)', mic: 'Kondensator (AKG/Røde)', stand: 'Högt bomstativ', standEn: 'Tall boom', notes: 'Stereopar R', notesEn: 'Stereo pair R' },
  { ch: '08', source: 'Elbas (Bosse)', sourceEn: 'Bass Guitar (Bosse)', mic: 'Aktiv DI / Balanserad XLR ut', stand: '—', standEn: '—', notes: 'Fender P-Bass / Ampeg, AUX 3', notesEn: 'Fender P-Bass / Ampeg, AUX 3' },
  { ch: '09', source: 'Elgitarr (Marcus)', sourceEn: 'Guitar Amp (Marcus)', mic: 'Shure SM57 / Sennheiser e906', stand: 'Litet bomstativ', standEn: 'Short boom', notes: 'Fender Tweed, AUX 2', notesEn: 'Fender Tweed, AUX 2' },
  { ch: '10', source: 'Munspel (Janis)', sourceEn: 'Harmonica (Janis)', mic: 'Shure SM57 / Bullet / DI', stand: 'Litet bomstativ / DI', standEn: 'Short boom / DI', notes: 'Rörstärkare eller DI, AUX 1', notesEn: 'Tube amp or DI, AUX 1' },
  { ch: '11', source: 'Janis Huvudsång', sourceEn: 'Lead Vocals (Janis)', mic: 'Shure 55SH / SM58', stand: 'Högt bomstativ', standEn: 'Tall boom', notes: 'Center fram, lite delay/reverb, AUX 1', notesEn: 'Center front, subtle delay/verb, AUX 1' },
  { ch: '12', source: 'Bosse Körsång', sourceEn: 'Backing Vocals (Bosse)', mic: 'Shure SM58', stand: 'Högt bomstativ', standEn: 'Tall boom', notes: 'Scen höger (publikens vänster), AUX 3', notesEn: 'Stage right (audience left), AUX 3' },
  { ch: '13', source: 'Marcus Körsång', sourceEn: 'Backing Vocals (Marcus)', mic: 'Shure SM58', stand: 'Högt bomstativ', standEn: 'Tall boom', notes: 'Scen vänster (publikens höger), AUX 2', notesEn: 'Stage left (audience right), AUX 2' },
]

// Print function
const printPage = () => {
  if (import.meta.server) return
  window.print()
}

// Plain Text Export
const exportTechRiderAsTxt = () => {
  if (import.meta.server) return
  trackPublicEvent('epk_rider_download', {
    targetId: 'tech-rider-txt',
    targetLabel: 'Teknisk Rider (.txt)',
  })

  const dateStr = new Date().toLocaleDateString('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

  let output = '============================================================\r\n'
  output += 'DET 7:e GUNGET — TEKNISK RIDER & SCENPLOT\r\n'
  output += `Genererad: ${dateStr}\r\n`
  output += 'Webb: https://www.det7egunget.se/epk\r\n'
  output += `Bokningskontakt: ${contactEmail.value}\r\n`
  output += '============================================================\r\n\r\n'

  output += '1. SNABBFAKTA\r\n'
  output += '------------------------------------------------------------\r\n'
  output += 'Sättning: 4 musiker (sång/munspel, elgitarr, elbas, trummor)\r\n'
  output += 'Genre: Blues, bluesrock & svängig rock\'n\'roll\r\n'
  output += 'Speltid: 2x45 min eller 3x40 min (efter ök)\r\n'
  output += 'Scenyta: Minst ca 4 x 3 meter med stabil konstruktion\r\n'
  output += 'Ström: Minst 2 st separata jordade 230V 10A/16A uttag på scen\r\n\r\n'

  output += '2. SCENPLOT (SETT UR PUBLIKENS SYNVINKEL / FRONT OF HOUSE)\r\n'
  output += '------------------------------------------------------------\r\n'
  output += '           [BAKRE SCENVÄGG / DRAPERI]\r\n\r\n'
  output += '                  [TRUMMOR: JONAS]\r\n'
  output += '               Trumset på matta (min 2x2m)\r\n'
  output += '               Monitor AUX 4 / 230V ström\r\n\r\n'
  output += ' [BAS: BOSSE]                             [GITARR: MARCUS]\r\n'
  output += ' Ampeg basstärkare                        Fender Tweed stärkare\r\n'
  output += ' Sångmick (SM58)                          Sångmick (SM58)\r\n'
  output += ' Monitor AUX 3 / 230V                     Monitor AUX 2 / 230V\r\n\r\n'
  output += '                  [SÅNG & MUNSPEL: JANIS]\r\n'
  output += '               Shure 55SH / SM58 sångmick\r\n'
  output += '               Munspelsstärkare / DI\r\n'
  output += '               Monitor AUX 1 / 230V ström\r\n\r\n'
  output += '           [SCENKANT / PUBLIK (FOH)]\r\n\r\n'

  output += '3. KANALLISTA (13 KANALER)\r\n'
  output += '------------------------------------------------------------\r\n'
  output += 'CH | KÄLLA                | MICK / DI           | STATIV       | MONITOR & NOT\r\n'
  output += '---+----------------------+---------------------+--------------+------------------------\r\n'
  channelList.forEach((c) => {
    const chStr = c.ch.padEnd(2, ' ')
    const srcStr = c.source.padEnd(20, ' ').substring(0, 20)
    const micStr = c.mic.padEnd(19, ' ').substring(0, 19)
    const stdStr = c.stand.padEnd(12, ' ').substring(0, 12)
    output += `${chStr} | ${srcStr} | ${micStr} | ${stdStr} | ${c.notes}\r\n`
  })
  output += '\r\n'

  output += '4. BACKLINE & TEKNIK\r\n'
  output += '------------------------------------------------------------\r\n'
  output += '* Bandet tar med: Elgitarr- och basförstärkare, personliga instrument, pedaler, trumset samt personliga sångmickar (Shure 55SH).\r\n'
  output += '* Arrangören tillhandahåller: Välljudande PA dimensionerat för lokalen, 4 monitorlinjer (AUX 1-4), mickar/kablar enligt kanallista, och 230V jordad ström.\r\n'
  output += '* Mindre gig / privatfester: Bandet kan vid behov tillhandahålla eget kompakt PA-system.\r\n\r\n'

  output += '5. HOSPITALITY (LOGE & FIKA)\r\n'
  output += '------------------------------------------------------------\r\n'
  output += '* Mat: Varm måltid för 4 personer före eller efter soundcheck.\r\n'
  output += '* Kaffe: Obegränsat med nybryggt kaffe (livsviktigt!).\r\n'
  output += '* Dryck: Mineralvatten, läsk och några kalla öl för efter giget.\r\n'
  output += '* Loge: Låsbart och uppvärmt utrymme med 4 stolar, spegel och toalett.\r\n'
  output += '* Ankomst: Normalt 2 timmar innan dörrarna öppnar.\r\n\r\n'
  output += '============================================================\r\n'

  const blob = new Blob([output], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `Det-7e-Gunget-Teknisk-Rider-${dateStr}.txt`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)

  showToast('✓ Teknisk Rider laddades ner som .txt!')
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 pt-4 sm:pt-6 pb-16 lg:px-10 space-y-10">
    <!-- Header -->
    <div class="print:hidden">
      <PageHeader
        :title="t('epk.page_title')"
        :description="t('epk.page_desc')"
      />
    </div>

    <!-- Toast notification -->
    <Transition name="fade">
      <div
        v-if="toastMessage"
        class="fixed bottom-6 right-6 z-50 bg-neutral text-primary border border-primary/40 px-5 py-3 rounded-xl shadow-2xl font-bold text-sm flex items-center gap-2"
      >
        <span>⚡</span> {{ toastMessage }}
      </div>
    </Transition>

    <!-- ================================================================= -->
    <!-- EPK WORKBENCH: INTEGRATED TABBED PANEL (Like IDE Editor) -->
    <!-- ================================================================= -->
    <div class="print:hidden rounded-2xl border-2 border-primary/30 bg-base-200 shadow-2xl overflow-hidden">
      <!-- 1. Equal-width 3-column EPK Tab Bar -->
      <div
        role="tablist"
        :aria-label="t('epk.page_title')"
        class="grid grid-cols-3 bg-base-300/75 dark:bg-neutral/90 border-b border-primary/25 select-none"
      >
        <!-- Tab 1: Presskit -->
        <button
          id="epk-tab-press"
          type="button"
          role="tab"
          :aria-selected="activeTab === 'press'"
          :tabindex="activeTab === 'press' ? 0 : -1"
          aria-controls="epk-panel-press"
          class="group relative flex flex-col lg:flex-row items-center justify-center gap-1 lg:gap-2.5 px-2 py-2.5 sm:px-4 sm:py-3 lg:px-6 lg:py-3.5 min-w-0 text-xs sm:text-sm font-heading cursor-pointer transition-all border-r border-primary/20 dark:border-base-100/30 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          :class="activeTab === 'press'
            ? 'bg-base-200 text-primary font-bold z-10'
            : 'bg-base-300/60 dark:bg-neutral/40 text-base-content/80 dark:text-neutral-content/75 hover:text-base-content hover:bg-base-200/50'"
          @click="activeTab = 'press'"
          @keydown="handleTabKeydown($event, 'press')"
        >
          <span
            v-if="activeTab === 'press'"
            class="absolute bottom-0 left-0 right-0 h-0.75 bg-primary z-20"
          />
          <span class="text-sm sm:text-base text-primary/85 font-mono shrink-0" aria-hidden="true">{ }</span>
          <span class="sm:hidden leading-tight wrap-break-word">{{ locale === 'en' ? 'Press Kit' : 'Presskit' }}</span>
          <span class="hidden sm:inline leading-snug whitespace-normal wrap-break-word">{{ t('epk.tab_press') }}</span>
        </button>

        <!-- Tab 2: Rider -->
        <button
          id="epk-tab-rider"
          type="button"
          role="tab"
          :aria-selected="activeTab === 'rider'"
          :tabindex="activeTab === 'rider' ? 0 : -1"
          aria-controls="epk-panel-rider"
          class="group relative flex flex-col lg:flex-row items-center justify-center gap-1 lg:gap-2.5 px-2 py-2.5 sm:px-4 sm:py-3 lg:px-6 lg:py-3.5 min-w-0 text-xs sm:text-sm font-heading cursor-pointer transition-all border-r border-primary/20 dark:border-base-100/30 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          :class="activeTab === 'rider'
            ? 'bg-base-200 text-primary font-bold z-10'
            : 'bg-base-300/60 dark:bg-neutral/40 text-base-content/80 dark:text-neutral-content/75 hover:text-base-content hover:bg-base-200/50'"
          @click="activeTab = 'rider'"
          @keydown="handleTabKeydown($event, 'rider')"
        >
          <span
            v-if="activeTab === 'rider'"
            class="absolute bottom-0 left-0 right-0 h-0.75 bg-primary z-20"
          />
          <span class="text-sm sm:text-base text-primary/85 font-mono shrink-0" aria-hidden="true">⚡</span>
          <span class="sm:hidden leading-tight wrap-break-word">{{ locale === 'en' ? 'Rider & Stage' : 'Rider & Scen' }}</span>
          <span class="hidden sm:inline leading-snug whitespace-normal wrap-break-word">{{ t('epk.tab_rider') }}</span>
        </button>

        <!-- Tab 3: Hospitality -->
        <button
          id="epk-tab-hospitality"
          type="button"
          role="tab"
          :aria-selected="activeTab === 'hospitality'"
          :tabindex="activeTab === 'hospitality' ? 0 : -1"
          aria-controls="epk-panel-hospitality"
          class="group relative flex flex-col lg:flex-row items-center justify-center gap-1 lg:gap-2.5 px-2 py-2.5 sm:px-4 sm:py-3 lg:px-6 lg:py-3.5 min-w-0 text-xs sm:text-sm font-heading cursor-pointer transition-all text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          :class="activeTab === 'hospitality'
            ? 'bg-base-200 text-primary font-bold z-10'
            : 'bg-base-300/60 dark:bg-neutral/40 text-base-content/80 dark:text-neutral-content/75 hover:text-base-content hover:bg-base-200/50'"
          @click="activeTab = 'hospitality'"
          @keydown="handleTabKeydown($event, 'hospitality')"
        >
          <span
            v-if="activeTab === 'hospitality'"
            class="absolute bottom-0 left-0 right-0 h-0.75 bg-primary z-20"
          />
          <span class="text-sm sm:text-base text-primary/85 font-mono shrink-0" aria-hidden="true">☕</span>
          <span class="sm:hidden leading-tight wrap-break-word">{{ locale === 'en' ? 'Hospitality' : 'Loge & Fika' }}</span>
          <span class="hidden sm:inline leading-snug whitespace-normal wrap-break-word">{{ t('epk.tab_hospitality') }}</span>
        </button>
      </div>

      <!-- 2. Integrated Content Area (Sitting directly beneath the tab bar, 0px gap!) -->
      <div class="p-6 sm:p-8 space-y-10 bg-base-200">
        <!-- ================================================================= -->
        <!-- TAB 1: PRESS KIT & MEDIA -->
        <!-- ================================================================= -->
        <div v-show="activeTab === 'press'" id="epk-panel-press" role="tabpanel" aria-labelledby="epk-tab-press" class="space-y-10">
          <!-- Fast Facts for Promoters -->
          <div class="bg-base-100/50 p-6 sm:p-7 rounded-2xl border border-primary/20 space-y-6">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-primary/15 pb-4">
              <div>
                <span class="text-xs uppercase font-bold text-secondary font-mono tracking-widest block">{{ t('epk.badge') }}</span>
                <h2 class="font-heading text-2xl sm:text-3xl text-primary font-bold">{{ t('epk.fast_facts_title') }}</h2>
              </div>
              <NuxtLink :to="localePath('/contact')" class="group btn btn-xs sm:btn-sm btn-outline btn-primary rounded-full px-4 inline-flex items-center gap-1.5 self-start sm:self-auto">
                <span>{{ t('nav.book') }}</span>
                <SectionArrow />
              </NuxtLink>
            </div>

        <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-6 text-sm">
          <div class="space-y-1 bg-base-100/60 p-4 rounded-xl border border-primary/10">
            <span class="text-xs text-base-content/60 uppercase font-bold block">{{ t('epk.fact_genre') }}</span>
            <span class="font-bold text-primary">{{ t('epk.fact_genre_val') }}</span>
          </div>
          <div class="space-y-1 bg-base-100/60 p-4 rounded-xl border border-primary/10">
            <span class="text-xs text-base-content/60 uppercase font-bold block">{{ t('epk.fact_lineup') }}</span>
            <span class="font-bold text-base-content/90">{{ t('epk.fact_lineup_val') }}</span>
          </div>
          <div class="space-y-1 bg-base-100/60 p-4 rounded-xl border border-primary/10">
            <span class="text-xs text-base-content/60 uppercase font-bold block">{{ t('epk.fact_set_length') }}</span>
            <span class="font-bold text-base-content/90">{{ t('epk.fact_set_length_val') }}</span>
          </div>
          <div class="space-y-1 bg-base-100/60 p-4 rounded-xl border border-primary/10">
            <span class="text-xs text-base-content/60 uppercase font-bold block">{{ t('epk.fact_origin') }}</span>
            <span class="font-bold text-base-content/90">{{ t('epk.fact_origin_val') }}</span>
          </div>
        </div>
      </div>

      <!-- Press Bios (Short & Long) -->
      <div class="grid lg:grid-cols-2 gap-8">
        <!-- Short Bio -->
        <div class="stage-card rounded-2xl p-6 sm:p-7 bg-base-200/80 border border-primary/20 shadow-lg flex flex-col justify-between space-y-4">
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-3">
              <h3 class="font-heading text-lg sm:text-xl text-primary font-bold">{{ t('epk.bio_short_title') }}</h3>
              <span class="badge badge-sm badge-outline border-primary/40 font-mono text-[10px] shrink-0 whitespace-nowrap uppercase">
                {{ locale === 'en' ? 'Short' : 'Kort' }}
              </span>
            </div>
            <p class="text-sm text-base-content/85 leading-relaxed bg-base-100/80 p-4 rounded-xl border border-primary/15 font-sans">
              "{{ t('epk.bio_short_text') }}"
            </p>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-outline btn-primary rounded-full self-start gap-1.5 text-xs font-bold max-w-full whitespace-normal h-auto py-1.5"
            @click="copyToClipboard(t('epk.bio_short_text'), t('epk.copied_toast'))"
          >
            <span>📋</span>
            <span>{{ t('epk.copy_bio_btn') }}</span>
          </button>
        </div>

        <!-- Long Bio -->
        <div class="stage-card rounded-2xl p-6 sm:p-7 bg-base-200/80 border border-primary/20 shadow-lg flex flex-col justify-between space-y-4">
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-3">
              <h3 class="font-heading text-lg sm:text-xl text-primary font-bold">{{ t('epk.bio_long_title') }}</h3>
              <span class="badge badge-sm badge-outline border-primary/40 font-mono text-[10px] shrink-0 whitespace-nowrap uppercase">
                {{ locale === 'en' ? 'Full' : 'Fullständig' }}
              </span>
            </div>
            <p class="text-sm text-base-content/85 leading-relaxed bg-base-100/80 p-4 rounded-xl border border-primary/15 font-sans">
              "{{ t('epk.bio_long_text') }}"
            </p>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-outline btn-primary rounded-full self-start gap-1.5 text-xs font-bold max-w-full whitespace-normal h-auto py-1.5"
            @click="copyToClipboard(t('epk.bio_long_text'), t('epk.copied_toast'))"
          >
            <span>📋</span>
            <span>{{ t('epk.copy_bio_btn') }}</span>
          </button>
        </div>
      </div>

      <!-- High-Res Press Photos -->
      <div class="space-y-6">
        <div class="border-b border-primary/20 pb-3 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h3 class="font-heading text-2xl text-primary font-bold">{{ t('epk.download_photos_title') }}</h3>
            <p class="text-xs text-base-content/75 mt-1">{{ t('epk.download_photos_desc') }}</p>
          </div>
          <div class="text-[11px] font-mono text-secondary font-bold">
            {{ t('epk.photo_credits') }}
          </div>
        </div>

        <div data-epk-press-photos class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
          <div
            v-for="photo in displayPressPhotos"
            :key="photo.id"
            data-epk-photo-card
            class="@container stage-card rounded-2xl bg-base-200/90 border border-primary/25 shadow-lg group hover:border-primary/60 transition-all flex flex-col justify-between min-w-0"
          >
            <Hover3DCard
              :href="photo.url"
              target="_blank"
              rel="noopener noreferrer"
              material="glossy"
              :aria-label="`${locale === 'en' ? photo.titleEn : photo.title} (${photo.resolution})`"
              class="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
              inner-class="relative aspect-4/3 overflow-hidden rounded-t-2xl bg-black"
            >
              <NuxtImg
                :src="photo.url"
                :provider="resolveNuxtImgProvider(photo.url)"
                :alt="locale === 'en' ? photo.titleEn : photo.title"
                class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 filter contrast-105"
                loading="lazy"
              />
              <span class="absolute top-2 right-2 badge badge-neutral text-[10px] font-mono border-primary/30 shadow pointer-events-none">
                {{ photo.resolution }}
              </span>
            </Hover3DCard>

            <div class="p-4 space-y-3 min-w-0">
              <div class="min-w-0">
                <h4 class="font-heading font-bold text-sm text-primary line-clamp-1">
                  {{ locale === 'en' ? photo.titleEn : photo.title }}
                </h4>
                <span class="text-[11px] text-base-content/60 font-sans block">{{ photo.orientation }}</span>
              </div>

              <div
                data-epk-photo-actions
                class="flex flex-col @[305px]:flex-row @[305px]:flex-wrap items-stretch @[305px]:items-center justify-between gap-2 pt-2 border-t border-primary/10 min-w-0"
              >
                <a
                  :href="photo.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-epk-action="preview"
                  class="btn btn-xs btn-ghost text-xs text-base-content/70 hover:text-primary max-w-full whitespace-normal h-auto min-h-7 py-1 leading-tight justify-center @[305px]:justify-start"
                >
                  <span aria-hidden="true">🔍</span>
                  <span>{{ locale === 'en' ? 'Preview' : 'Förhandsgranska' }}</span>
                </a>
                <a
                  :href="photo.url"
                  :download="photo.title + '.jpg'"
                  data-epk-action="download"
                  class="btn btn-xs btn-primary rounded-full font-bold gap-1 shadow max-w-full whitespace-normal h-auto min-h-7 py-1 px-3 leading-tight justify-center"
                >
                  <span aria-hidden="true">⬇️</span>
                  <span>{{ t('epk.download_photo_btn') }}</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Official Logos -->
      <div class="space-y-6">
        <div class="border-b border-primary/20 pb-3">
          <h3 class="font-heading text-2xl text-primary font-bold">{{ t('epk.logos_title') }}</h3>
          <p class="text-xs text-base-content/75 mt-1">{{ t('epk.logos_desc') }}</p>
        </div>

        <div class="grid sm:grid-cols-2 gap-6">
          <div
            v-for="logo in brandLogos"
            :key="logo.id"
            class="stage-card rounded-2xl p-6 bg-base-200/90 border border-primary/25 shadow-lg flex flex-col sm:flex-row items-center gap-6 justify-between"
          >
            <div class="w-32 h-32 shrink-0 bg-neutral/80 rounded-2xl p-3 border border-primary/20 flex items-center justify-center shadow-inner">
              <NuxtImg :src="logo.url" :alt="logo.title" class="max-h-full max-w-full object-contain filter drop-shadow" />
            </div>
            <div class="space-y-3 flex-1 text-center sm:text-left">
              <div>
                <h4 class="font-heading font-bold text-base text-primary">{{ locale === 'en' ? logo.titleEn : logo.title }}</h4>
                <span class="text-xs text-secondary font-mono">{{ logo.format }}</span>
              </div>
              <p class="text-xs text-base-content/70 leading-relaxed">
                Perfekt för konsertaffischer, festivalflyers, programblad och digital marknadsföring.
              </p>
              <a
                :href="logo.url"
                :download="logo.title + '.webp'"
                class="btn btn-sm btn-outline btn-primary rounded-full font-bold gap-1 text-xs shadow inline-flex max-w-full whitespace-normal h-auto min-h-8 py-1.5 leading-tight"
              >
                <span aria-hidden="true">⬇️</span>
                <span>{{ t('epk.download_photo_btn') }}</span>
              </a>
            </div>
          </div>
        </div>
      </div>

      <!-- Organizer Documents & Poster Templates -->
      <div v-if="dbDocuments && dbDocuments.length > 0" class="space-y-6">
        <div class="border-b border-primary/20 pb-3 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h3 class="font-heading text-2xl text-primary font-bold">
              {{ locale === 'en' ? 'Promoter Documents & Poster Templates' : 'Arrangörsdokument & Affischmallar' }}
            </h3>
            <p class="text-xs text-base-content/75 mt-1">
              {{ locale === 'en' ? 'Print-ready materials and promoter sheets for upcoming concerts and events.' : 'Tryckfärdiga affischmallar och arrangörsbilagor för konsert- och festivalarrangörer.' }}
            </p>
          </div>
          <a
            href="/api/epk/zip"
            download="Det-7e-Gunget-Komplett-Presskit.zip"
            class="btn btn-xs btn-outline btn-warning rounded-full font-bold gap-1 shadow self-start sm:self-auto"
          >
            <span>📦</span>
            <span>{{ locale === 'en' ? 'Download All in ZIP' : 'Ladda ner allt i ZIP' }}</span>
          </a>
        </div>

        <div class="grid sm:grid-cols-2 gap-6">
          <div
            v-for="doc in dbDocuments"
            :key="doc.id"
            class="stage-card rounded-2xl p-6 bg-base-200/90 border border-primary/25 shadow-lg flex flex-col justify-between space-y-4 group hover:border-primary/50 transition-all"
          >
            <div class="flex items-start gap-4">
              <div class="w-12 h-12 rounded-2xl bg-secondary/15 border border-secondary/30 flex items-center justify-center shrink-0 text-2xl shadow-inner">
                📄
              </div>
              <div class="space-y-1.5 flex-1 min-w-0">
                <div class="flex items-center justify-between gap-2">
                  <h4 class="font-heading font-bold text-base text-primary truncate" :title="locale === 'en' && doc.titleEn ? doc.titleEn : doc.titleSv">
                    {{ locale === 'en' && doc.titleEn ? doc.titleEn : doc.titleSv }}
                  </h4>
                  <span v-if="doc.fileSize" class="badge badge-neutral text-[10px] font-mono border-primary/30 shrink-0">
                    {{ doc.fileSize }}
                  </span>
                </div>
                <p class="text-xs text-base-content/75 leading-relaxed line-clamp-2">
                  {{ locale === 'en' && doc.descriptionEn ? doc.descriptionEn : doc.descriptionSv }}
                </p>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-primary/10 min-w-0">
              <a
                :href="doc.fileUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn-xs btn-ghost text-xs text-base-content/70 hover:text-primary max-w-full whitespace-normal h-auto min-h-7 py-1 leading-tight"
              >
                <span aria-hidden="true">🔍</span>
                <span>{{ locale === 'en' ? 'Preview' : 'Förhandsgranska' }}</span>
              </a>
              <a
                :href="doc.fileUrl"
                :download="(locale === 'en' && doc.titleEn ? doc.titleEn : doc.titleSv) + '.pdf'"
                class="btn btn-xs btn-primary rounded-full font-bold gap-1.5 shadow max-w-full whitespace-normal h-auto min-h-7 py-1 px-3 leading-tight"
              >
                <span aria-hidden="true">⬇️</span>
                <span>{{ locale === 'en' ? 'Download' : 'Ladda ner' }}</span>
              </a>
            </div>
          </div>
        </div>
      </div>

      <!-- Live Samples & Jukebox -->
      <div class="rounded-2xl p-8 bg-linear-to-r from-base-200 via-base-100 to-base-200 border-2 border-primary/40 shadow-xl flex flex-col md:flex-row items-center justify-between gap-6">
        <div class="space-y-2 text-center md:text-left">
          <h3 class="font-heading text-2xl text-primary font-bold">{{ t('epk.listen_samples_title') }}</h3>
          <p class="text-sm text-base-content/80 max-w-xl">
            {{ t('epk.listen_samples_desc') }}
          </p>
        </div>
        <div class="flex items-center gap-3 flex-wrap justify-center">
          <NuxtLink :to="localePath('/music')" class="btn btn-primary rounded-full font-bold shadow-md">
            {{ t('epk.open_jukebox_btn') }}
          </NuxtLink>
          <a
            href="https://youtube.com/@det7egunget"
            target="_blank"
            rel="noopener noreferrer"
            class="btn btn-outline btn-secondary rounded-full font-bold text-xs"
          >
            {{ t('epk.open_youtube_btn') }}
          </a>
        </div>
      </div>
    </div>

    <!-- TAB 2: TECHNICAL RIDER & STAGE PLOT -->
    <div v-show="activeTab === 'rider'" id="epk-panel-rider" role="tabpanel" aria-labelledby="epk-tab-rider">
      <EpkTechnicalRiderTab :channel-list="channelList" />
    </div>

    <!-- TAB 3: HOSPITALITY RIDER -->
    <div v-show="activeTab === 'hospitality'" id="epk-panel-hospitality" role="tabpanel" aria-labelledby="epk-tab-hospitality">
      <EpkHospitalityTab />
    </div>
  </div>
</div>

    <!-- ================================================================= -->
    <!-- BOTTOM ACTION BAR: DOWNLOADS & TOOLS (Under content) -->
    <!-- ================================================================= -->
    <div class="print:hidden stage-card p-6 sm:p-8 rounded-2xl bg-base-200/95 border-2 border-primary/30 shadow-2xl text-center space-y-4">
      <div class="max-w-xl mx-auto space-y-1">
        <span class="text-xs uppercase font-bold text-secondary font-mono tracking-widest block">
          Arrangörsverktyg & Offline-material
        </span>
        <h3 class="font-heading text-xl sm:text-2xl text-primary font-bold">
          Ladda ner material eller skriv ut för konserten
        </h3>
        <p class="text-xs text-base-content/70">
          Ta med ridern till mixerbordet, spara teknisk patchlista eller hämta alla högupplösta pressfoton och affischmallar i en samlad ZIP-fil.
        </p>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-3 pt-2">
        <a
          href="/api/epk/zip"
          download="Det-7e-Gunget-Komplett-Presskit.zip"
          class="tooltip tooltip-top btn btn-warning rounded-full gap-2 font-bold text-warning-content shadow-lg hover:scale-105 transition-transform text-xs sm:text-sm px-6"
          :data-tip="locale === 'en' ? 'Download full press kit bundle (photos, logos, documents) as ZIP' : 'Ladda ner alla pressfoton, logotyper och dokument i en samlad ZIP-fil'"
        >
          <span class="text-base sm:text-lg">📦</span>
          <span>{{ locale === 'en' ? 'Full Press Kit (.zip)' : 'Komplett Presskit (.zip)' }}</span>
        </a>

        <button
          type="button"
          class="tooltip tooltip-top btn btn-outline btn-primary rounded-full gap-2 font-bold shadow text-xs sm:text-sm hover:scale-105 transition-transform px-5"
          :data-tip="t('epk.export_txt_btn')"
          @click="exportTechRiderAsTxt"
        >
          <span class="text-base sm:text-lg">💾</span>
          <span>{{ t('epk.export_txt_btn') }}</span>
        </button>

        <button
          type="button"
          class="tooltip tooltip-top btn btn-primary rounded-full gap-2 font-bold shadow-lg text-xs sm:text-sm hover:scale-105 transition-transform px-5"
          :data-tip="t('epk.export_print_btn')"
          @click="printPage"
        >
          <span class="text-base sm:text-lg">🖨️</span>
          <span>{{ t('epk.export_print_btn') }}</span>
        </button>
      </div>
    </div>

    <!-- DEDICATED PRINT VIEW (@media print only) -->
    <EpkPrintRiderView :channel-list="channelList" :contact-email="contactEmail" />
  </div>
</template>

<style scoped>
@media print {
  /* Hide all regular website chrome */
  :deep(header),
  :deep(footer),
  :deep(nav),
  .site-header,
  .site-footer,
  .mobile-bottom-nav {
    display: none !important;
  }

  body {
    background: white !important;
    color: black !important;
  }
}
</style>
