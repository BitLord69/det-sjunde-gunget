<template>
  <div class="grid grid-cols-1 gap-4">
        <!-- Spelningar -->
        <div id="sec-admin-gigs" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/gigs</span>
              <span class="text-xl">🗓️</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Spelningar & Gigs</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Lägg upp nya spelningar, uppdatera tider, spelställen och hantera biljettlänkar.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>Spelstatus &amp; Fri entré:</strong> Välj status (<em>Kommande</em>, <em>Utsålt</em>, <em>Avklarat</em> eller <em>Inställt</em>). <strong>🎟️ Fri entré</strong> är ett eget fristående attribut så att en gratis spelning även kan markeras som <em>Avklarat</em> eller <em>Inställt</em>.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📅 Prenumererbar kalender (.ics):</strong> Alla kommande (och nyligen inställda) spelningar publiceras automatiskt på <code>/api/gigs/calendar.ics</code> så besökare kan prenumerera via Apple Kalender, Google Kalender och Outlook direkt från <code>/gigs</code>.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⏰ Tidsangivelse:</strong> Tidsfältet hanterar automatiskt alla format (t.ex. 20:00 eller 20.00) och bevarar lokal svensk tidzon utan förskjutning.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>Google Rich Results:</strong> Genererar automatiskt Schema.org Event-data för sökmotorer.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📱 Dela till Facebook & Instagram:</strong> Kräver en permanent Page Access Token i miljövariablerna (FB_PAGE_ACCESS_TOKEN). Stödjer både vanliga flödesinlägg och 24-timmars Stories till både Facebook och Instagram. Se guiden <code>FACEBOOK_PERMANENT_TOKEN_GUIDE.md</code> i projektet för instruktioner hur den genereras så den aldrig går ut.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <div class="space-y-1.5 leading-relaxed">
                  <p>
                    <strong>🎨 Vintage Affisch-studio &amp; Officiell Konsertaffisch:</strong> Klicka på <em>Affisch</em>-knappen på valfritt gig (även tillgänglig för publiken på startsidan och i Biljettluckan) för att skapa affischer i 5 retrostilar – inklusive <strong>Retro Sunburst (Originalmall)</strong> med vinyl-emblem, solstrålar, stadssiluett och hörnmikrofoner (samt 1-klicks nedladdning utan text), utöver Sonet, Chess, Sun och Neon – i 3 format (Affisch 3:4, Story 9:16, Kvadrat).
                  </p>
                  <p>
                    <strong>🔤 Typsnitt &amp; motiv:</strong> Välj mellan 7 rundade typsnitt med fullt Å/Ä/Ö-stöd (<em>Poetsen One</em> m.fl.) och komponera med bandets logotyp, 7 photoshoot-bilder, galleriet, <strong>🤖 Gemini AI-konst</strong> (5 bluesmiljöer eller egen prompt), eget foto eller ren vintage-typografi – med sepia, svartvitt, duotone eller naturlig färg.
                  </p>
                  <p>
                    <strong>💾 Spara &amp; Story:</strong> Klicka <strong>Spara som officiell affisch</strong> så sparas den till giget och blir klickbar på publikens biljetter, eller använd <strong>🚀 Publicera Story</strong> för 24h Story på Facebook och Instagram.
                  </p>
                </div>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🖼️ Bilder och videor till spelning:</strong> I gigredigeraren kan du koppla befintliga galleribilder och YouTube-videor direkt till en spelning, söka/filtrera på kategori, ändra inbördes ordning och bekräfta valfria datumförslag. Inga filer dupliceras, och borttagen koppling raderar aldrig originalbilden eller videon. På publikens <code>/gigs</code> visas en kompakt 3-bilders miniatyrrad, mekanisk knapprad (<em>Setlista</em> / <em>Bilder</em> / <em>Videor</em>) och direktlänk till varje spelning.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⏱️ Live Gig-nedräkning:</strong> Startsidan och spelningssidan visar ett levande retro-ur som tickar ner dagar, timmar, minuter och sekunder till nästa spelning, med automatisk "I KVÄLL!"-indikator och blues-fallback när inga datum är spikade.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/gigs" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Spelningar →
          </NuxtLink>
        </div>

        <!-- Låtar & Repertoar -->
        <div id="sec-admin-songs" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/songs</span>
              <span class="text-xl">🎵</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Låtar & Repertoar</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Hantera hela repertoaren, egna ljudfiler och vintage vinylsingelomslag.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎙️ Egen ljuduppladdning:</strong> MP3, WAV, AAC m.fl. upp till 50 MB direkt till Vercel Blob.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✨ Text, Ackord &amp; Författare:</strong> Sökbar låtbank med fält för <strong>Textförfattare</strong> &amp; <strong>Musikförfattare</strong> (visas i Sångboken och Jukeboxen) samt automatisk engelsk AI-översättning via snabbknapp.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎨 Cover Studio:</strong> Stämplar automatiskt bandnamn, titel och slumpat retro-katalognummer på 7"-singelomslag.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⏱️ Synka text (Tap-to-sync & AI):</strong> Stämpla textrader i takt till musiken med mellanslag eller låt Gemini AI generera tidsstämplar (LRC) för Jukeboxens rullande teleprompter med stöd för intro och solopauser.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📸 Flexibla bildkällor:</strong> Välj ur bandets 7 photoshoot-bilder, sajtens galleri, eget foto eller AI.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✨ Släppdatum &amp; Nytt släpp-aura:</strong> Ange valfritt <strong>Släppdatum</strong> i låtredigeraren så får låten automatiskt ett varmt bärnstenssken och en diskret <strong>★ NY / ★ NEW</strong>-stämpel på startsidans vinylsinglar, jukeboxens titelremsor och spelarens display i 30 kalenderdagar från släppdagen (svensk tid). Framtida datum aktiveras först på släppdagen, och äldre låtar utan datum påverkas inte.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔍 Förstora & Dela:</strong> Klicka på förhandsvisningsbilden för högupplöst granskning, eller dela direkt till sociala medier.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/songs" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Låtar →
          </NuxtLink>
        </div>

        <!-- Nyheter & Banduppdateringar -->
        <div id="sec-admin-news" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/news</span>
              <span class="text-xl">📰</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Nyheter &amp; Inlägg</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Publicera nyhetsinlägg till startsidans svepbara hero-karusell och /news.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✨ Svepbar Hero:</strong> De 5 senaste publicerade inläggen visas direkt under logotypen (före Kommande gig).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⏰ Utkast &amp; Schemaläggning:</strong> Spara opublicerade utkast eller välj framtida datum &amp; tid så att nyheten publiceras automatiskt vid släpp.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔗 Automatiska länkar, AI-bild &amp; delning:</strong> Webbadresser (<code>https://...</code>) och <code>[länktext](url)</code> i brödtexten blir klickbara hyperlänkar på <code>/news</code>. Ladda upp bild, skapa en <strong>🤖 AI-bild utifrån texten</strong> (med valfri bandlikhet), AI-översätt SV → EN och korsposta till Facebook &amp; Instagram.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/news" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Nyheter →
          </NuxtLink>
        </div>

        <!-- Setlist & Scenpapper -->
        <div id="sec-admin-setlist" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/setlist</span>
              <span class="text-xl">📋</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Setlist & Scenpapper</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Bygg och strukturera låtordningen inför konserter och jam.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✋ Dra & släpp:</strong> Ändra enkelt låtordning med musen på datorn eller fingret på mobilen.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⏱️ Total speltid:</strong> Räknar automatiskt ut konsertens beräknade längd.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🖨️ A4-scenpapper:</strong> Skriv ut tydliga monitorpapper med extra stora och läsbara titlar.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📋 Exportera text:</strong> Kopiera eller spara som ren textfil (.txt) till bandchatten.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/setlist" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Setlist →
          </NuxtLink>
        </div>

        <!-- Riff & Idébanken -->
        <div id="sec-admin-ideas" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/ideas</span>
              <span class="text-xl">🎙️</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Riff- & Idébanken</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Bandets digitala replokalsarkiv för snabba musikaliska idéer och jam.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎙️ Röstmemo:</strong> Spela in ljudidéer direkt i mobilen med grafisk live VU-mätare.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🥁 Tap Tempo:</strong> Fånga låtens BPM genom att klicka i takt, och ange grundton.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🐢 0.75x Slow-down:</strong> Spela upp i långsammare tempo för att enkelt planka licks hemma.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/ideas" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Idébanken →
          </NuxtLink>
        </div>

        <!-- Galleri & Presskit -->
        <div id="sec-admin-gallery" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/gallery</span>
              <span class="text-xl">📷</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Galleri, Presskit & Dokument</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Hantera foton, ramstilar, arrangörsmaterial och officiell EPK på <NuxtLink to="/epk" target="_blank" class="text-primary font-bold underline">/epk</NuxtLink>.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🏷️ Underkategorier &amp; Tidslinje:</strong> Skapa, döp om (SV/EN), sortera och ta bort gallerikategorier (t.ex. <em>Live</em>, <em>Backstage</em>, <em>Repetitioner</em>, <em>Studio</em>) under <em>Underkategorier för galleriet</em>. Borttagning raderar aldrig foton — de blir bara okategoriserade. Du kan även ange valfritt <strong>Fotodatum</strong> så grupperas bilderna automatiskt i månadstidslinjen på <code>/gallery</code> (odaterade hamnar i <em>Arkiv</em>).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🖼️ Retro Ramstilar:</strong> Polaroid, Stilren svart ram, Tejp, Grunge och Träram med automatisk kontrast.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⭐ Presskit (EPK):</strong> 1-klicksknapp för att styra vilka 300 DPI-foton som ingår för arrangörer.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎸 Bandsidan:</strong> 1-klicksknapp för att styra vilka bilder som slumpas fram på <NuxtLink to="/about" target="_blank" class="text-primary font-bold underline">/about</NuxtLink>.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📄 PDF & Dokument:</strong> Ladda upp A3-affischer, riderbilagor och pressmeddelanden.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📁 Batch-uppladdning:</strong> Välj eller släpp flera foton samtidigt! Välj gemensam kategori, ramstil och bildtext i förväg. Systemet identifierar upplösning och 300 DPI automatiskt och visar förloppsindikator per bild och totalt.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎸 Koppla bilder till spelningar (enskilt &amp; masskoppling):</strong> Kryssa i flera konsertbilder direkt i galleriöversikten för att masskoppla dem till en spelning, eller hantera spelningskopplingar direkt i bildredigeraren (samma funktion finns i videoredigeraren under <code>/admin/videos</code>).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✨ AI & Dela:</strong> Snabbknapp för engelsk bildtext och direktpublicering till sociala medier.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/gallery" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Galleri & Presskit →
          </NuxtLink>
        </div>

        <div id="sec-admin-media" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 space-y-3">
          <span class="badge badge-primary font-mono font-bold text-xs">/admin/media</span>
          <h3 class="font-heading text-lg font-bold text-primary">Mediebibliotek</h3>
          <p class="text-sm">Sök på visningsnamn eller originalfilnamn och filtrera fritt med snabbknapparna för filtyp (t.ex. Bilder, Ljud) i kombination med registerstatus (t.ex. Med träff, Utan träff, Skyddade, Kontroll), eller sortera i svensk ordning A–Ö. Färgpunkten bredvid varje fil visar snabbt status (grön = verifierad, gul = skyddad, röd = behöver kontrolleras). Tryck på en fil för att se detaljer och var den används. På mobilen tar ”Alla filer” dig tillbaka. Aa förstorar texten.</p>
          <p class="text-sm"><strong>Egna visningsnamn:</strong> Öppna en fil i biblioteket och välj ”Byt visningsnamn” för att ge den ett tydligt namn (t.ex. ”Bandfoto – December 2026”) med fullt stöd för Å, Ä och Ö. Den fysiska filen, medieadressen och originalfilnamnet ändras aldrig. Du kan när som helst återställa originalfilnamnet, och båda namnen går att söka på i biblioteket och bildväljaren.</p>
          <p class="text-sm"><strong>Dubblettkontroll vid uppladdning:</strong> När du laddar upp en bild i Galleri, Bandmedlemmar, Nyheter, Låtar eller Affisch-studion kontrollerar systemet automatiskt filens SHA-256-kontrollsumma innan något skickas upp. Om en identisk verifierad bild redan finns i mediebiblioteket visas förhandsvisning, namn och användning med valen ”Använd befintlig bild”, ”Ladda upp ändå” eller ”Avbryt”. Administratörers profilbilder kontrolleras inte mot delade publika bilder.</p>
          <p class="text-sm">I Låtar, Cover Studio, Nyheter, Galleri, Bandmedlemmar och Affisch-studion (som inloggad admin) finns knappen ”Välj från mediebiblioteket”. Där kan du söka fram tumnaglar, snabbfiltrera på registerträffar, förhandsgranska bilder i full storlek, se aktuell användning och välja ”Använd denna bild” för att återanvända en befintlig verifierad bild utan duplicering. Inget sparas förrän du sparar i formuläret. Profilbilder för administratörer laddas fortsatt upp separat för att inte begränsa delade publika bilder.</p>
          <p class="text-sm">Ett enda bildfält kan visas i galleriet, på bandsidan och i presskitet. ”Utan registerträff” betyder bara att registret saknar en koppling. Kontrollera alltid användningen i filinformationen.</p>
          <p class="text-sm">Välj ”Skyddade” för att granska äldre filer. Öppna en fil för att se namn, storlek och uppladdningstid eller spela upp en inspelning. Tryck på bilden i filinformationen för att förstora den. Välj ”Originalstorlek” och dra för att se detaljer. Stäng med krysset eller Esc.</p>
          <p class="text-sm">För en skyddad historisk fil utan känd användning kan du välja ”Kontrollera inför radering”. Kontrollera även externa länkar. Skriv RADERA och välj ”Radera permanent” bara om filen ska tas bort för gott. Biblioteket kontrollerar användningen igen. Vid osäkert resultat, läs in biblioteket på nytt innan du gör något mer.</p>
          <p class="text-sm">En äldre nyhetsbild är sparad som WebP trots att filnamnet slutar på .jpg. Den kan förhandsvisas men är fortfarande markerad för granskning och kan inte användas för bildbyte.</p>
          <p class="text-sm">Välj ”Byt bild” på en verifierad bild och följ de fyra stegen (Välj bild → Välj platser → Granska → Klart). Med ”Byt endast här” väljer du ett bildfält eller en förekomst. Du kan också välja flera platser eller byta överallt. Platser som delar ett bildfält ändras tillsammans.</p>
          <p class="text-sm">I granskningssteget visas ”Sida vid sida” som standard så att du ser beskärningen i sidans ram, och du kan även växla till ”Jämför med reglage” för att dra mellan före och efter. Kontrollera beskärning, bildtexter och pressbildens upplösning innan du bekräftar. Filer och bildtexter finns kvar. Redan skapade affischer och publicerade inlägg på sociala medier skapas inte om.</p>
          <p class="text-sm">Om någon bytt bilden medan du redigerar i Galleri, Bandet eller Videor stoppas din sparning. Granska den aktuella bilden. Välj ”Behåll övriga ändringar” för att ta med dina redigeringar utan att återställa den gamla bilden, eller läs in senaste versionen utan utkastet. Kontrollera fälten och spara igen.</p>
          <p class="text-sm">Skyddade filer, privat material och oklara kopplingar kan stoppa ett byte. Vid en konflikt, hämta aktuella uppgifter och granska igen. Om svaret uteblir kan bytet ha lyckats. Kontrollera båda bilderna innan du försöker igen.</p>
          <NuxtLink to="/admin/media" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Mediebibliotek →
          </NuxtLink>
        </div>

        <!-- Videor & YouTube -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/videos</span>
              <span class="text-xl">🎬</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Videor & YouTube</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Hantera liveklipp, musikvideor och synkning mot bandets YouTube-kanal.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🏷️ Videokategorier:</strong> Skapa, döp om (SV/EN), sortera och ta bort kategorier (t.ex. <em>Live</em>, <em>Musikvideor</em>, <em>Backstage</em>, <em>Intervjuer</em>) under <em>Videokategorier</em>. Borttagning raderar aldrig videor — de blir bara okategoriserade. Kategorifiltret på <code>/videos</code> kombineras med sökning och bevaras när besökare växlar mellan Rutnät och Tidslinje.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>⚡ YouTube-synk &amp; statistik:</strong> Nya videor importeras automatiskt en gång per dygn (eller via direktknappen). Visningar, gilla-markeringar och kommentarer hämtas också automatiskt en gång per dygn från YouTube och visas skrivskyddat på videokorten och i videoredigeraren. Om du byter YouTube-länk på en video rensas gammal statistik automatiskt tills nästa uppdatering. På den publika sidan <code>/videos</code> kan besökare sortera rutnätet på <em>Standardordning</em>, <em>Mest visade</em>, <em>Nyaste först</em> och <em>Äldsta först</em> (tidslinjen behåller alltid kronologisk ordning).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔗 Enkel länkning &amp; översättning:</strong> Klistra in en YouTube-länk med automatisk hämtning av titel och miniatyr, samt stöd för både svensk och engelsk beskrivning med AI-översättning.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🛡️ Cookie-samtycke:</strong> Inbyggt GDPR-skydd för alla inbäddade videospelare.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📢 Dela:</strong> Publicera eller schemalägg videoinlägg direkt till Facebook & Instagram med taggar.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/videos" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Videor →
          </NuxtLink>
        </div>

        <!-- Fan Central & Moderering -->
        <div id="sec-admin-fancentral" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/fancentral</span>
              <span class="text-xl">📌</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Fan Central & Moderering</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Granska och moderera konsertbilder och hälsningar från besökare.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📌 Granskningskö:</strong> Granska foto, fotograf, plats och hälsning före publicering på korktavlan.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📍 Nålfärg & Vinkel:</strong> Välj nålfärg och rotation för en snygg vintagekänsla.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🛡️ Spamskydd:</strong> Automatisk filvalidering (max 10 MB), IP-frekvensbegränsning och 1-klicks e-postspärr.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/fancentral" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Fan Central →
          </NuxtLink>
        </div>

        <!-- Sociala Taggar & Inlägg -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/hashtags</span>
              <span class="text-xl">🏷️</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Sociala Medier & Taggar</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Organisera och hantera bandets officiella hashtags för Facebook och Instagram.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🏷️ Kategorier:</strong> Sortera taggar efter gig, låtar, merch eller allmänt bandliv.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📋 1-klicks kopiering:</strong> Markera relevanta taggar och kopiera komplett inläggstext direkt till urklipp.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/hashtags" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Taggar →
          </NuxtLink>
        </div>

        <!-- Bokningsförfrågningar -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/messages</span>
              <span class="text-xl">📬</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Bokningar & Meddelanden</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Inkorg för inkommande boknings- och arrangörsförfrågningar från kontaktformuläret.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📬 Detaljer:</strong> Datum, spelställe, gage, kontaktperson, länk och adress med Google Maps.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🚦 Statusflöde:</strong> Sätt status (<em>Oläst</em>, <em>Väntar på svar</em>, <em>Accepterad</em>, <em>Avböjd</em>, <em>Arkiverad</em>).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📝 Interna anteckningar:</strong> Spara anteckningar om tider, logi, gage eller orsak till avböjning.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🛡️ Spamskydd:</strong> Osynlig bot-fälla, IP-begränsning och 1-klicks kopiering av e-post.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/messages" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Bokningar →
          </NuxtLink>
        </div>

        <!-- Besöksstatistik & Publikpuls -->
        <div id="sec-admin-analytics" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/analytics</span>
              <span class="text-xl">📊</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Besöksstatistik & Publikpuls</h3>
            <p class="text-xs text-base-content/90 font-medium">
              100 % egen, GDPR-säker förstapartsanalys som enbart mäter sajtens publika sidor (inloggade admins och botar filtreras bort automatiskt).
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📈 Trafik- & Konsertpuls:</strong> Unika besökare, sidvisningar, live-publik (senaste 5 min) och trafikgraf där inbokade speldagar markeras med 🎸.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📍 Geografi & Källor:</strong> Se toppstäder och länder (via Vercel Edge), enheter, språkval (SV/EN) samt trafikkällor (Facebook, Instagram, Google, QR/Affisch).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🏆 Jukebox- & Gig-toppen:</strong> Mest spelade låtarna i Jukeboxen, karaokevisningar samt vilka gig som fått flest biljettklick, kalenderexporter och affischvisningar.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>💼 Arrangörsradar & Spårningslänkar:</strong> Realtidslogg över när och från vilken stad arrangörer laddar ner Presskit (.zip) eller Tech Rider på <code>/epk</code>, samt länkbyggare för <code>?ref=poster</code> / <code>?ref=fb</code>.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📊 Statistikrapport till Discord:</strong> Publicera en visuell dashboard-bild (PNG) med grafer, nyckeltal, topplåtar och trafik direkt till bandets Discord-kanal via knappen <em>Skicka statistikrapport</em> eller automatiskt varje dygn via <strong>Schemalagda jobb</strong>.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📺 YouTube-statistik &amp; Kanalöversikt:</strong> Längst ner på <code>/admin/analytics</code> finns en egen sektion för officiell YouTube-statistik (prenumeranter, totala kanalvisningar och offentliga videor för hela kanalen, samt sorterbar tabell med visningar, gilla-markeringar och kommentarer för hemsidans registrerade videor). Statistiken uppdateras automatiskt en gång per dygn och kan därför skilja sig tillfälligt från realtidssiffrorna på YouTube. Med knappen <em>Uppdatera YouTube-statistik</em> kan alla administratörer hämta färska siffror manuellt (med en kort paus mellan klick för att skydda dagskvoten). Statusmärket visar om statistiken är <em>Uppdaterad</em>, <em>Delvis uppdaterad</em>, om <em>API-nyckel saknas</em>, om <em>Kvoten är förbrukad</em> eller om hämtningen misslyckades. Ett streck (–) betyder att siffran saknas, är dold på YouTube (t.ex. avstängda kommentarer eller dolda gilla-markeringar) eller att videon är privat/borttagen – det visas aldrig som en falsk nolla.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/analytics" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Besöksstatistik →
          </NuxtLink>
        </div>

        <!-- Nyhetsbrev -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/subscribers</span>
              <span class="text-xl">💌</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Nyhetsbrevsprenumeranter</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Lista och översikt över alla fans som registrerat sig för bandets digitala nyhetsbrev.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>💌 Automatisk synk:</strong> Synkroniseras direkt med nyhetsbrevsplattformen Brevo.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🛡️ Spamskydd:</strong> Verifierad inskrivning med IP-frekvensbegränsning och bot-fälla.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/subscribers" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Nyhetsbrev →
          </NuxtLink>
        </div>

        <!-- Merch -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/merch</span>
              <span class="text-xl">👕</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Merch & Produkter</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Hantera visning av bandets officiella t-shirts, kepsar och muggar.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>👕 Spreadshop-koppling:</strong> Synkroniseras automatiskt i bakgrunden med Spreadshop.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔄 Synka nu:</strong> Manuell snabbknapp för att direkt hämta in nya artiklar, priser och direktlänkar.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/merch" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Merch →
          </NuxtLink>
        </div>

        <!-- Bandprofiler -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/band</span>
              <span class="text-xl">👥</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Bandmedlemmar</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Uppdatera medlemmarnas presentationer, instrument, utrustning och profilbilder.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>👥 Medlemsprofiler:</strong> Janis, Marcus, Bosse och Jonas på "Om oss"-sidan.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎸 Utrustningslistor:</strong> Gitarrer, förstärkare, trumset och munspel.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✨ AI-översättning:</strong> 1-klicksknapp för att automatiskt översätta biografier till engelska.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/band" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Bandmedlemmar →
          </NuxtLink>
        </div>

        <!-- Sajtinställningar -->
        <div id="sec-admin-settings" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/settings</span>
              <span class="text-xl">⚙️</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Inställningar & Notiser</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Bandets centrala kontrollpanel för tekniska kopplingar och notiser.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔔 Discord-aviseringar & Statistikrapport:</strong> Få notiser i bandets Discord vid nya bokningar, fan-foton och gästboksinlägg, samt en automatisk daglig visuell statistikrapport (PNG-dashboard via dygnscron kl. 04:00 eller direkt via knappen <em>Skicka statistikrapport</em>) med valbar tidsperiod (7 dagar som standard).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🏆 Automatiska milstolpar (Discord):</strong> Avstängt som standard tills ni slår på det under <em>Inställningar</em>. Firar genomförda spelningar (inställda räknas aldrig), unika spelplatser, publicerade gallerifoton, låtsläppsjubileer och årsdagen för första dokumenterade spelningen (Stockholmstid) via befintlig dygnscron. Första aktiveringen sparar redan uppnådda trösklar tyst som baslinje så kanalen inte översvämmas. Ni kan förhandsgranska texterna lokalt och se full leveranshistorik (utan att några webhook-hemligheter exponeras).</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📧 Kontakt-e-post:</strong> Styr dynamiskt bandets e-postadress i sidfot, formulär och EPK.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🤖 Google Gemini AI:</strong> API-nyckel för AI-skivomslag och översättningar.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🧪 Testläge (Mock Mode):</strong> Testa sociala medie-delningar utan att posta skarpt.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📺 YouTube:</strong> Konfigurera kanal-ID, dygnscron och auto-posting.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🌐 Domäner & Adresser:</strong> Både <code>sjundegunget.se</code> och <code>detsjundegunget.se</code> (inklusive <code>www</code>) stöds och vidarebefordras sömlöst med gemensamt cookie-samtycke och SSL.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/settings" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Inställningar →
          </NuxtLink>
        </div>

        <!-- Administratörer -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/admins</span>
              <span class="text-xl">👥</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Administratörer & Konton</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Översikt över bandets alla administratörer och inloggningsbehörigheter.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>👥 Konton:</strong> Se alla som har tillgång till administrationspanelen.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>✉️ Hantering:</strong> Bjud in nya bandmedlemmar via e-post eller ta bort tidigare konton.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/admins" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Admins →
          </NuxtLink>
        </div>

        <!-- Schemalagda jobb -->
        <div id="sec-admin-jobs" class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/jobs</span>
              <span class="text-xl">⏱️</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Schemalagda jobb</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Översikt över webbplatsens fem oberoende automatiska jobb (Vercel Cron), körhistorik och manuell körning.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🕒 Fasta scheman (skrivskyddade):</strong> Merch (04:00 UTC), YouTube-videor (05:00 UTC), YouTube-statistik (06:00 UTC), Automatiska milstolpar (07:00 UTC) och Discord-statistikrapport (08:00 UTC). Svensk lokal tid visas automatiskt för både vintertid (CET) och sommartid (CEST). Tidsändring kräver ny driftsättning.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🎚️ Automatik &amp; Kör nu:</strong> Alla bandadministratörer kan slå på/av automatisk körning per jobb samt köra ett jobb manuellt direkt. (Om YouTube-statistik pausas fortsätter ändå 30-dagarsrensningen av utgången cache utan API-anrop.)</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>📜 Körhistorik &amp; Felsynlighet:</strong> Sparar körhistorik i 90 dagar. Om ett Discord-utskick får statusen <em>Osäker leverans</em> skickas det inte om automatiskt. Manuell körning av Discord-rapporten kräver alltid bekräftelse och kringgår dubblettskyddet — kontrollera därför Discord-kanalen först.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/jobs" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Schemalagda jobb →
          </NuxtLink>
        </div>

        <!-- Min Profil & Kontoinställningar -->
        <div class="bg-base-200/70 p-5 rounded-2xl border border-primary/30 flex flex-col justify-between space-y-3 hover:border-primary transition-all">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="badge badge-primary font-mono font-bold text-xs">/admin/profile</span>
              <span class="text-xl">👤</span>
            </div>
            <h3 class="font-heading text-lg font-bold text-primary">Min Profil & Inloggningar</h3>
            <p class="text-xs text-base-content/90 font-medium">
              Personliga kontoinställningar för din egen inloggning i kontrollrummet.
            </p>
            <ul class="space-y-1.5 text-xs text-base-content/80">
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>👤 Profil:</strong> Ändra namn, inloggnings-e-post och profilbild.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🏠 Personlig startsida:</strong> Välj en sida under Min Profil och klicka på Spara startsida. Valet gäller ditt konto på alla enheter när du öppnar /admin. Låtar är standard för nya och befintliga konton. Direktlänkar och länkar till en viss flik eller bokning går fortfarande till sitt mål. Om databasuppdateringen inte är genomförd används Låtar och valet kan inte sparas.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔑 Lösenord:</strong> Byt lösenord eller skicka säker återställningslänk.</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span class="text-primary font-bold">•</span>
                <span><strong>🔗 Social inloggning:</strong> Koppla ditt Google-, GitHub- eller Facebook-konto medan du är inloggad. Endast en redan kopplad identitet kan användas för inloggning.</span>
              </li>
            </ul>
          </div>
          <NuxtLink to="/admin/profile" class="btn btn-sm btn-outline btn-primary rounded-xl font-bold w-full">
            Gå till Min Profil →
          </NuxtLink>
        </div>
      </div>
</template>
