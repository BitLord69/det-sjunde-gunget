<script setup lang="ts">
definePageMeta({
  layout: 'admin',
  middleware: 'admin-auth',
})

useSeoMeta({
  title: 'Hjälp & Bandmanual | Det 7:e Gunget Admin',
})

const printManual = () => {
  if (import.meta.client) {
    window.print()
  }
}

const scrollTo = (id: string) => {
  if (import.meta.client) {
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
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

    <!-- Quick Navigation / Innehållsförteckning -->
    <div class="bg-base-200/80 p-5 rounded-2xl border border-primary/20 shadow-lg space-y-4">
      <h2 class="font-heading text-lg text-primary font-bold flex items-center gap-2">
        <span>📑</span> Snabbnavigering i Manualen
      </h2>
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs font-bold">
        <button
          type="button"
          class="btn btn-sm btn-ghost bg-base-100 hover:bg-primary/20 text-left justify-start border border-primary/10 rounded-xl"
          @click="scrollTo('sec-filosofi')"
        >
          1. Filosofi & Översikt
        </button>
        <button
          type="button"
          class="btn btn-sm btn-ghost bg-base-100 hover:bg-primary/20 text-left justify-start border border-primary/10 rounded-xl"
          @click="scrollTo('sec-publika-sidor')"
        >
          2. Publika Sidor
        </button>
        <button
          type="button"
          class="btn btn-sm btn-ghost bg-base-100 hover:bg-primary/20 text-left justify-start border border-primary/10 rounded-xl"
          @click="scrollTo('sec-paskagg')"
        >
          3. Påskägg & Interaktivitet
        </button>
        <button
          type="button"
          class="btn btn-sm btn-ghost bg-base-100 hover:bg-primary/20 text-left justify-start border border-primary/10 rounded-xl"
          @click="scrollTo('sec-admin')"
        >
          4. Admin-kontrollrummet
        </button>
        <button
          type="button"
          class="btn btn-sm btn-ghost bg-base-100 hover:bg-primary/20 text-left justify-start border border-primary/10 rounded-xl"
          @click="scrollTo('sec-arbetsfloden')"
        >
          5. Arbetsflöden (Scenarion)
        </button>
        <button
          type="button"
          class="btn btn-sm btn-ghost bg-base-100 hover:bg-primary/20 text-left justify-start border border-primary/10 rounded-xl"
          @click="scrollTo('sec-drift')"
        >
          6. Teknisk Drift
        </button>
      </div>
    </div>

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

      <div id="sec-admin-pwa" class="bg-base-200/70 p-4 sm:p-5 rounded-2xl border border-primary/30 space-y-2">
        <h3 class="font-heading text-base font-bold text-primary">📲 Installera admin som app</h3>
        <p class="text-xs sm:text-sm text-base-content/85">Välj Installera admin eller Installationsguide i datorns adminhuvud, mobilens användarmeny eller kortet Admin som app under Min profil. Om webbläsaren erbjuder en installationsruta kan du bekräfta den där.</p>
        <p class="text-xs sm:text-sm text-base-content/85">På iPhone eller iPad: öppna adminsidan i Safari, tryck på Dela och välj Lägg till på hemskärmen. I andra webbläsare kan motsvarande alternativ finnas i webbläsarens meny; det stöds inte överallt.</p>
        <p class="text-xs sm:text-sm text-base-content/85">Efter inloggning förbereds automatiskt ett separat offline-läsläge. Status och länk till läsläget visas under adminhuvudet. Låt sidan vara öppen tills förberedelsen är klar. Vid nätverksbortfall öppnas läsläget; direktstart och appens genvägar kan också öppna det när appen har förberetts på enheten.</p>
        <p class="text-xs sm:text-sm text-base-content/85">Läsläget innehåller låtar, texter och ackord, setlist, spelningar, galleribeskrivningar och sammanfattad statistik. Sju dagar förbereds automatiskt. För att förbereda ett annat intervall, välj det i statistikvyn online och vänta på beskedet att offlinekopian är förberedd. I läsläget kan du välja mellan 24 timmar, 7, 30 och 90 dagar samt all tid; intervall som saknas eller har gått ut markeras. Endast antal unika besökare, sidvisningar, låttextvisningar och jukeboxspelningar sparas, inte detaljerade statistikuppgifter. Siffrorna visar läget när kopian förbereddes och uppdateras inte offline.</p>
        <p class="text-xs sm:text-sm text-base-content/85">Upp till 40 miniatyrer, totalt högst 4 MB, förbereds separat efter textkopian; status och läsläget visar hur många som finns. Bilder för samma galleriobjekt och bildkälla återanvänds. Saknade bilder försöks normalt igen tidigast efter en timme; högst cirka 8 MiB bilddata per förberedelse och 2 MiB per källbild hämtas, med viss nätverksöverskjutning möjlig. Endast godkända bildkällor används och fullstora bilder sparas inte. Om bildhämtning eller lagring misslyckas fungerar textkopian ändå. Idéer, meddelanden, konton och inställningar ingår inte. Ingen redigering, uppladdning eller kö för senare synkronisering finns. Osparade ändringar kan gå förlorade när nätverket bryts.</p>
        <p class="text-xs sm:text-sm text-base-content/85">Den lokala kopian gäller högst sju dagar och aldrig längre än serverns sessionsutgång, förutsatt att enhetens klocka fortsätter gå korrekt. Utloggning, kontobyte och nekad serverbehörighet rensar kopian när lokal lagring fungerar. Offline är inte en ny serverinloggning: återkallad behörighet kan inte upptäckas utan nätverk, och data kan läsas av den som har lokal åtkomst till enheten. Skydda därför enheten och undvik delade datorer. Webbläsaren kan också rensa eller blockera lagringen.</p>
        <p class="text-xs sm:text-sm text-base-content/85">Utloggning rensar först den lokala kopian och försöker sedan återkalla sessionen på servern, även i läsläget. Om återkallelsen inte kan bekräftas visas en varning: anslut och använd knappen för nytt försök innan du loggar in på nytt. Vid databasfel behålls sessionscookien för återförsöket. Om cookien saknas kan återkallelsen av den tidigare sessionen inte bekräftas; kontakta en administratör. Om kopian inte kan rensas, rensa webbplatsens lagring manuellt på enheten. Vid misstänkt stulen cookie, kontakta en administratör för manuell återkallelse av sessionen i databasen; lösenordsbyte återkallar inte befintliga sessioner. Tills återkallelsen lyckas kan sessionen gälla till sin utgång.</p>
        <p class="text-xs sm:text-sm text-base-content/85">Efter utloggning återaktiveras offlineförberedelse efter lyckad lösenordsinloggning, lösenordsåterställning eller social inloggning som påbörjas på inloggningssidan i samma flik. Om social offlineverifiering misslyckas tillfälligt visas en varning och ett nytt försök görs vid nästa adminnavigering. Om servern hann använda engångsbeviset men svaret försvann kan återförsöket inte lyckas: starta en ny inloggning. Om webbläsaren blockerar lokal lagring eller säker kryptografi kan social inloggning fungera utan offlineförberedelse. Genvägar visas bara på plattformar som stöder dem. En tidigare installerad publik app ersätts inte automatiskt och kan behöva tas bort manuellt.</p>
      </div>

      <!-- Alla 15 Admin-modulkort -->
      <AdminHelpModulesGrid />
    </section>

    <!-- Sektion 5–6: Steg-för-steg Guider & Teknisk Drift -->
    <AdminHelpWorkflowsAndOpsSection />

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
