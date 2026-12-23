<script setup lang="ts">
definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Hjälp & Bandmanual | Det 7:e Gunget Admin',
})

interface TocItem {
  id: string
  label: string
  sub?: boolean
}

const tocItems: TocItem[] = [
  { id: 'sec-filosofi', label: '1. Filosofi & Översikt' },
  { id: 'sec-publika-sidor', label: '2. Publika Sidor' },
  { id: 'sec-paskagg', label: '3. Påskägg & Interaktivitet' },
  { id: 'sec-admin', label: '4. Admin-kontrollrummet' },
  { id: 'sec-admin-pwa', label: 'Installera admin som app', sub: true },
  { id: 'sec-admin-gigs', label: 'Spelningar & Gigs', sub: true },
  { id: 'sec-admin-songs', label: 'Låtar & Repertoar', sub: true },
  { id: 'sec-admin-news', label: 'Nyheter & Inlägg', sub: true },
  { id: 'sec-admin-setlist', label: 'Setlist', sub: true },
  { id: 'sec-admin-ideas', label: 'Idébank', sub: true },
  { id: 'sec-admin-gallery', label: 'Galleri & EPK', sub: true },
  { id: 'sec-admin-media', label: 'Mediebibliotek', sub: true },
  { id: 'sec-admin-fancentral', label: 'Fan Central', sub: true },
  { id: 'sec-admin-analytics', label: 'Statistik & Radar', sub: true },
  { id: 'sec-admin-jobs', label: 'Schemalagda jobb', sub: true },
  { id: 'sec-admin-settings', label: 'Inställningar & Notiser', sub: true },
  { id: 'sec-arbetsfloden', label: '5. Arbetsflöden (Scenarion)' },
  { id: 'sec-scenario-a', label: 'A. Boka nytt gig', sub: true },
  { id: 'sec-scenario-b', label: 'B. Spellista & scenpapper', sub: true },
  { id: 'sec-scenario-c', label: 'C. Riff i replokalen', sub: true },
  { id: 'sec-scenario-d', label: 'D. Lösenord & social login', sub: true },
  { id: 'sec-scenario-e', label: 'E. Granska fan-bilder', sub: true },
  { id: 'sec-scenario-f', label: 'F. Presskit & rider', sub: true },
  { id: 'sec-scenario-g', label: 'G. Cover Studio', sub: true },
  { id: 'sec-scenario-h', label: 'H. Textsynk (LRC)', sub: true },
  { id: 'sec-drift', label: '6. Teknisk Drift' },
]

const activeSectionId = ref<string>('sec-filosofi')
const isMobileTocOpen = ref(false)
const { scrollToElement } = useSmoothScroll()
let scrollRaf = 0

const activeTocItem = computed(() =>
  tocItems.find(item => item.id === activeSectionId.value) ?? tocItems[0]!
)

const updateActiveSection = () => {
  if (!import.meta.client) return
  const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24
  if (atBottom) {
    activeSectionId.value = tocItems[tocItems.length - 1]!.id
    return
  }

  const triggerY = 130
  let current = tocItems[0]!.id
  for (const item of tocItems) {
    const el = document.getElementById(item.id)
    if (!el) continue
    if (el.getBoundingClientRect().top <= triggerY) {
      current = item.id
    }
  }
  activeSectionId.value = current
}

const onScroll = () => {
  if (scrollRaf) return
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = 0
    updateActiveSection()
  })
}

onMounted(() => {
  updateActiveSection()
  window.addEventListener('scroll', onScroll, { passive: true })
})

onBeforeUnmount(() => {
  if (import.meta.client) {
    window.removeEventListener('scroll', onScroll)
    if (scrollRaf) window.cancelAnimationFrame(scrollRaf)
  }
})

const printManual = () => {
  if (import.meta.client) {
    window.print()
  }
}

const scrollTo = (id: string) => {
  if (import.meta.client) {
    activeSectionId.value = id
    isMobileTocOpen.value = false
    scrollToElement(id, 84)
  }
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-3 sm:px-6 pt-3 pb-10 lg:px-10 space-y-6 font-sans">
    <!-- Top Navigation Bar for Admin Pages -->
    <AdminNavBar />

    <!-- Header Section -->
    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-primary/20">
      <div class="space-y-1">
        <div class="flex items-center gap-2">
          <span class="text-2xl">🎸</span>
          <h1 class="font-heading text-2xl sm:text-3xl text-primary font-bold tracking-wide">
            Hjälp & Manual för Bandet
          </h1>
        </div>
        <p class="text-sm text-base-content/80">
          En komplett guide till alla funktioner, inställningar och arbetsflöden på <strong class="text-primary">Det 7:e Gunget</strong>.
        </p>
      </div>

      <!-- Action Buttons -->
      <div class="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          class="btn btn-outline btn-primary btn-sm rounded-full font-bold flex items-center gap-1.5"
          @click="printManual"
        >
          <span>🖨️</span>
          <span>Skriv ut / Spara PDF</span>
        </button>
        <NuxtLink
          to="/"
          target="_blank"
          class="btn btn-secondary btn-sm rounded-full font-bold flex items-center gap-1.5"
        >
          <span>🌐</span>
          <span>Öppna Publika Sajten ↗</span>
        </NuxtLink>
      </div>
    </div>

    <!-- Sticky Mobile Innehållsförteckning -->
    <div class="lg:hidden sticky top-16 z-30 print:hidden">
      <div class="bg-base-200/95 backdrop-blur-md rounded-2xl border border-primary/25 shadow-lg overflow-hidden">
        <button
          type="button"
          class="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-xs font-bold text-primary"
          :aria-expanded="isMobileTocOpen"
          @click="isMobileTocOpen = !isMobileTocOpen"
        >
          <span class="flex items-center gap-2 truncate">
            <span>📑</span>
            <span class="truncate">{{ activeTocItem.label }}</span>
          </span>
          <span class="text-[11px] opacity-80 shrink-0">{{ isMobileTocOpen ? '▲ Dölj' : '▼ Innehåll' }}</span>
        </button>
        <nav
          v-if="isMobileTocOpen"
          aria-label="Innehållsförteckning"
          class="border-t border-primary/15 px-2 py-2 max-h-72 overflow-y-auto space-y-0.5"
        >
          <button
            v-for="item in tocItems"
            :key="item.id"
            type="button"
            class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors"
            :class="[
              item.sub ? 'ml-3.5 pl-3 w-[calc(100%-0.875rem)]' : 'font-semibold',
              activeSectionId === item.id
                ? 'bg-primary/15 text-primary font-bold border-l-2 border-primary'
                : 'text-base-content/80 hover:bg-base-100/70 hover:text-primary',
            ]"
            @click="scrollTo(item.id)"
          >
            {{ item.label }}
          </button>
        </nav>
      </div>
    </div>

    <div class="lg:flex lg:items-start lg:gap-8">
      <!-- Flytande Innehållsförteckning (Desktop vänster) -->
      <aside
        aria-label="Innehållsförteckning"
        class="hidden lg:block lg:w-64 shrink-0 sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto print:hidden"
      >
        <div class="bg-base-200/80 p-4 rounded-2xl border border-primary/20 shadow-lg space-y-2.5">
          <h2 class="font-heading text-sm text-primary font-bold flex items-center gap-2 pb-2 border-b border-primary/15">
            <span>📑</span> Innehåll
          </h2>
          <nav class="space-y-0.5">
            <button
              v-for="item in tocItems"
              :key="item.id"
              type="button"
              class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs leading-snug transition-colors"
              :class="[
                item.sub ? 'ml-3.5 pl-3 w-[calc(100%-0.875rem)] text-[11px]' : 'font-semibold',
                activeSectionId === item.id
                  ? 'bg-primary/15 text-primary font-bold border-l-2 border-primary'
                  : 'text-base-content/75 hover:bg-base-100/70 hover:text-primary',
              ]"
              @click="scrollTo(item.id)"
            >
              {{ item.label }}
            </button>
          </nav>
        </div>
      </aside>

      <!-- Huvudinnehåll -->
      <div class="flex-1 min-w-0 max-w-4xl space-y-6">
        <!-- Sektion 1–3: Filosofi, Publika sidor & Påskägg -->
        <AdminHelpPublicAndEasterEggsSection />

        <!-- Sektion 4: Administrationspanelen -->
        <section id="sec-admin" class="space-y-6 pt-4">
      <div class="flex items-center gap-2 border-b border-primary/30 pb-2">
        <span class="text-xl">🛠️</span>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">4. Administrationspanelen – Bandets Kontrollrum</h2>
      </div>

      <!-- Mobilanpassning & Säkert Formulärskydd Info -->
      <div class="bg-primary/10 p-4 sm:p-5 rounded-2xl border border-primary/30 space-y-3">
        <div class="flex items-center gap-2 font-bold text-primary text-sm sm:text-base">
          <span>📱</span>
          <span>Mobiloptimerad Layout & Säkert Formulärskydd</span>
        </div>
        <p class="text-xs sm:text-sm text-base-content/85 leading-relaxed">
          Adminpanelen är helt anpassad för både mobiler och datorer med ett enhetligt, lättnavigerat gränssnitt:
        </p>
        <ul class="space-y-1.5 text-xs sm:text-sm text-base-content/85 pl-1">
          <li class="flex items-start gap-2">
            <span class="text-primary font-bold">🍔</span>
            <span><strong>Enkel mobilmeny:</strong> Högst upp finns snabbväxling för mörkt/ljust läge och användarmeny. Alla 16 moduler nås smidigt via hamburgermenyn (<strong>☰</strong>).</span>
          </li>
          <li class="flex items-start gap-2">
            <span class="text-primary font-bold">🛡️</span>
            <span><strong>Garanterat formulärskydd:</strong> Vid redigering markeras formuläret med en pulserande varningsindikator. Om du klickar på en annan menyflik utan att spara visas en tydlig dialog där du kan välja att stanna kvar eller kasta ändringarna.</span>
          </li>
          <li class="flex items-start gap-2">
            <span class="text-primary font-bold">ℹ️</span>
            <span><strong>Direkt snabbhjälp vid hovring &amp; tryck (<code>i</code>):</strong> Vid mer avancerade verktyg på adminsidorna (t.ex. LRC-synk, Cover Studio, Affisch-studio, EPK, Tap Tempo och Arrangörsradar) sitter en rund <strong>i</strong>-ikon. Håll muspekaren över (eller tryck på mobilen) för att se en kontextuell förklaring på plats med direktlänk hit till den kompletta manualen.</span>
          </li>
        </ul>
      </div>

      <div id="sec-admin-pwa" class="bg-base-200/70 p-5 sm:p-6 rounded-2xl border border-primary/30 space-y-4">
        <div class="border-b border-primary/15 pb-3">
          <h3 class="font-heading text-lg font-bold text-primary">📲 Installera admin som app</h3>
          <p class="text-xs sm:text-sm text-base-content/75 mt-1 max-w-2xl">
            Du kan installera adminpanelen som en fristående app på telefonen eller datorn för snabbare åtkomst utan webbläsarens flikar och adressfält (kräver vanlig internetuppkoppling).
          </p>
        </div>

        <div class="grid grid-cols-1 gap-4 text-xs sm:text-sm text-base-content/85 leading-relaxed">
          <div class="bg-base-100/60 p-4 rounded-xl border border-primary/15 space-y-2">
            <h4 class="font-heading font-bold text-primary text-sm">💻 Dator &amp; Android (Chrome / Edge)</h4>
            <p>
              Välj <strong>Installera admin</strong> eller <strong>Installationsguide</strong> i adminhuvudet, mobilens användarmeny eller på kortet <em>Admin som app</em> under <strong>Min profil</strong>, och bekräfta i webbläsarens ruta.
            </p>
          </div>

          <div class="bg-base-100/60 p-4 rounded-xl border border-primary/15 space-y-2">
            <h4 class="font-heading font-bold text-primary text-sm">📱 iPhone &amp; iPad (Safari)</h4>
            <p>
              Öppna adminsidan i <strong>Safari</strong>, tryck på <em>Dela</em>-knappen och välj <em>Lägg till på hemskärmen</em>. (Andra webbläsare på iOS stöder inte alltid appinstallation.)
            </p>
            <p class="text-base-content/70">
              Tips: Om du tidigare installerat den publika hemsidan som app kan du behöva ta bort den gamla ikonen manuellt.
            </p>
          </div>
        </div>
      </div>

      <!-- Alla 15 Admin-modulkort -->
      <AdminHelpModulesGrid />
    </section>

        <!-- Sektion 5–6: Steg-för-steg Guider & Teknisk Drift -->
        <AdminHelpWorkflowsAndOpsSection />
      </div>
    </div>

    <!-- Footer Quote -->
    <div class="text-center py-6 border-t border-primary/20 space-y-1">
      <p class="font-heading text-primary font-bold">Det 7:e Gunget — Keep on bluesin'!</p>
      <p class="text-xs text-base-content/60">Manual skapad för bandet. Uppdateras automatiskt vid nya funktioner.</p>
    </div>
  </div>
</template>

<style scoped>
@media print {
  body {
    background: white !important;
    color: black !important;
  }
}
</style>
