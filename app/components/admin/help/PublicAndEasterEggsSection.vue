<template>
  <div class="space-y-6">
<!-- Sektion 1: Filosofi & Översikt -->
    <section id="sec-filosofi" class="space-y-4 pt-4">
      <div class="flex items-center gap-2 border-b border-primary/30 pb-2">
        <span class="text-xl">🎙️</span>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">1. Översikt & Webbplatsens Filosofi</h2>
      </div>
      <div class="bg-base-200/50 p-5 sm:p-6 rounded-2xl border border-primary/20 space-y-3 text-sm leading-relaxed">
        <p>
          Webbplatsen för <strong>Det 7:e Gunget</strong> är skräddarsydd för ett 4-manna bluesrockband (alla 50+) med glimten i ögat. Tonen är varm, bluesig, humoristisk och modern – inte en dammig, stel kliché, utan full av energi och personlighet.
        </p>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
          <div class="bg-base-100 p-4 rounded-xl border border-primary/10 space-y-1">
            <span class="text-primary font-bold text-sm">👌 Enkelt för alla fyra</span>
            <p class="text-xs text-base-content/80">Alla i bandet har eget konto och kan lägga in spelningar, foton, ackord och låtidéer direkt i mobilen eller datorn utan att kunna koda.</p>
          </div>
          <div class="bg-base-100 p-4 rounded-xl border border-primary/10 space-y-1">
            <span class="text-primary font-bold text-sm">📱 Mobilanpassat</span>
            <p class="text-xs text-base-content/80">Optimerat för fans som kollar speldatum på bussen och för bandmedlemmar som snabbt vill spela in ett riff under ett jam i replokalen.</p>
          </div>
          <div class="bg-base-100 p-4 rounded-xl border border-primary/10 space-y-1">
            <span class="text-primary font-bold text-sm">⚡ Allt samlat</span>
            <p class="text-xs text-base-content/80">Inga spridda papperslappar eller försvunna röstmemon. Repertoar, texter, bokningar och setlists finns säkert i molnet.</p>
          </div>
        </div>
      </div>
    </section>

    <!-- Sektion 2: Publika Sidor -->
    <section id="sec-publika-sidor" class="space-y-4 pt-4">
      <div class="flex items-center gap-2 border-b border-primary/30 pb-2">
        <span class="text-xl">🌐</span>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">2. De Publika Sidorna (Vad besökaren ser)</h2>
      </div>
      <div class="overflow-x-auto bg-base-200/50 rounded-2xl border border-primary/20 shadow-md">
        <table class="table table-sm w-full text-left">
          <thead class="bg-base-300 text-primary text-xs font-mono uppercase tracking-wider">
            <tr>
              <th class="py-3 px-4">Sida</th>
              <th class="py-3 px-4">Länk</th>
              <th class="py-3 px-4">Beskrivning & Innehåll</th>
              <th class="py-3 px-4 text-right">Direktlänk</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-primary/10 text-xs sm:text-sm">
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Hem</td>
              <td class="font-mono text-secondary px-4 py-3">/</td>
              <td class="px-4 py-3">Startsida med stor videohjälte/bandfoto, snabbpuff för nästa gig, senaste nytt och interaktiv munspelslogga.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Om Bandet</td>
              <td class="font-mono text-secondary px-4 py-3">/about</td>
              <td class="px-4 py-3">Presentation av de fyra medlemmarna, instrument, historia och bandets karaktär.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/about" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Jukebox</td>
              <td class="font-mono text-secondary px-4 py-3">/music</td>
              <td class="px-4 py-3">Retro Jukebox med vinylsinglar. A-sida (egna låtar) och B-sida (covers). Inbäddade Spotify- och YouTube-spelare.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/music" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Nyheter</td>
              <td class="font-mono text-secondary px-4 py-3">/news</td>
              <td class="px-4 py-3">Bandets nyhetsarkiv med senaste nyheten framhävd överst och äldre uppdateringar i rutnät.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/news" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Spelningar</td>
              <td class="font-mono text-secondary px-4 py-3">/gigs</td>
              <td class="px-4 py-3">Kommande och tidigare spelningar, datum, spellokal, biljettlänkar samt 1-klicks export till Google Kalender och .ics.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/gigs" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Låttexter</td>
              <td class="font-mono text-secondary px-4 py-3">/lyrics</td>
              <td class="px-4 py-3">Sökbar låtbank med bandets texter, verser och låthistorier.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/lyrics" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Galleri</td>
              <td class="font-mono text-secondary px-4 py-3">/gallery</td>
              <td class="px-4 py-3">Livefoton och bandbilder i retro fotoramar med förstoringsfunktion (lightbox).</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/gallery" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Videor & Liveklipp</td>
              <td class="font-mono text-secondary px-4 py-3">/videos</td>
              <td class="px-4 py-3">Officiellt videogalleri med bandets YouTube-klipp, liveupptagningar och musikvideor. Spelarna är skyddade med GDPR- och cookie-samtycke.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/videos" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Fan Central</td>
              <td class="font-mono text-secondary px-4 py-3">/fancentral</td>
              <td class="px-4 py-3">Anslagstavla i kork med träram och nålade foton där besökare kan ladda upp konsertminnen och hälsningar. Maskinfläktar är diskret inblandade som en kul överraskning.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/fancentral" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Presskit & Tech Rider (EPK)</td>
              <td class="font-mono text-secondary px-4 py-3">/epk</td>
              <td class="px-4 py-3">
                <p class="font-medium text-base-content/90 mb-1">Dedikerad arrangörs- och pressresurs med allt på ett ställe:</p>
                <ul class="text-xs space-y-1 text-base-content/80 list-disc list-inside">
                  <li>Pressfoton (300 DPI) & logotyper</li>
                  <li>Kort & lång presstext med 1-klicks kopiering</li>
                  <li>Visuell scenplot, 13-kanalers patchlista & hospitality rider</li>
                  <li>Textfilsexport (.txt) & ren, bläckbesparande A4-utskrift (@media print)</li>
                </ul>
              </td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/epk" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
            <tr class="hover:bg-base-100/50">
              <td class="font-bold text-primary px-4 py-3">Kontakt & Bokning</td>
              <td class="font-mono text-secondary px-4 py-3">/contact</td>
              <td class="px-4 py-3">Bokningsförfrågningar för arrangörer samt kontaktformulär skyddat med antispam-filter.</td>
              <td class="px-4 py-3 text-right">
                <NuxtLink to="/contact" target="_blank" class="btn btn-ghost btn-xs text-primary underline">Öppna ↗</NuxtLink>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Sektion 3: Påskägg & Interaktivitet -->
    <section id="sec-paskagg" class="space-y-4 pt-4">
      <div class="flex items-center gap-2 border-b border-primary/30 pb-2">
        <span class="text-xl">✨</span>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">3. Interaktiva Funktioner & Påskägg</h2>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2">
            <span class="text-xl">🎶</span>
            <h3 class="font-heading text-base font-bold text-primary">Blues Harp Easter Egg</h3>
          </div>
          <p class="text-xs sm:text-sm text-base-content/80">
            Klicka på bandets runda logotyp högst upp på startsidan! Webbläsaren genererar ett bluesigt Chicago-munspelslick med tonböjning i realtid via Web Audio API.
          </p>
        </div>

        <div class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2.5">
          <div class="flex items-center gap-2">
            <span class="text-xl">📻</span>
            <h3 class="font-heading text-base font-bold text-primary">Retro Title Strips & Jukebox-knappsats</h3>
          </div>
          <p class="text-xs sm:text-sm text-base-content/85">
            Musiksidan fungerar som en klassisk vintage Wurlitzer-jukebox med interaktiv kontroll:
          </p>
          <ul class="text-xs sm:text-sm text-base-content/80 space-y-1 pl-1">
            <li class="flex items-start gap-1.5">
              <span class="text-primary font-bold">•</span>
              <span><strong>A- & B-sidor:</strong> Egna låtar till vänster (A-sidor) och covers till höger (B-sidor).</span>
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-primary font-bold">•</span>
              <span><strong>Knappsats:</strong> Välj spår via knapparna (A1, B2 osv.) precis som på en riktig jukebox.</span>
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-primary font-bold">•</span>
              <span><strong>Skivtallrik:</strong> Uppladdade låtar snurrar med vintage vinylknaster; streaminglänkar växlar till Spotify/YouTube.</span>
            </li>
          </ul>
        </div>

        <div class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2">
            <span class="text-xl">📅</span>
            <h3 class="font-heading text-base font-bold text-primary">1-klicks Kalenderknappar</h3>
          </div>
          <p class="text-xs sm:text-sm text-base-content/80">
            Under spelningar kan besökare med ett klick spara datumet i sin mobil (Google Calendar eller standardiserad <code class="text-primary font-mono">.ics</code>-fil för Apple & Outlook).
          </p>
        </div>

        <div class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2">
            <span class="text-xl">🌓</span>
            <h3 class="font-heading text-base font-bold text-primary">Mörkt & Ljust Läge</h3>
          </div>
          <p class="text-xs sm:text-sm text-base-content/80">
            Sajten anpassar sig automatiskt efter besökarens mobilläge och kan växlas manuellt. Båda lägena är optimerade för hög kontrast enligt WCAG AA.
          </p>
        </div>
      </div>
    </section>
  </div>
</template>
