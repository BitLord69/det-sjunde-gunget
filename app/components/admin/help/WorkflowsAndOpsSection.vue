<template>
  <div class="space-y-6">
<!-- Sektion 5: Steg-för-steg Guider (Vanliga arbetsflöden) -->
    <section id="sec-arbetsfloden" class="space-y-4 pt-4">
      <div class="flex items-center gap-2 border-b border-primary/30 pb-2">
        <span class="text-xl">💡</span>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">5. Steg-för-steg Guider (Vanliga arbetsflöden)</h2>
      </div>

      <div class="space-y-4">
        <!-- Scenario A -->
        <div id="sec-scenario-a" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario A</span>
            <h3 class="font-heading text-base">"Vi har bokat ett nytt gig – hur lägger jag upp det?"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>Gå till <NuxtLink to="/admin/gigs" class="text-primary font-bold underline">Spelningar (/admin/gigs)</NuxtLink> och klicka på <strong class="text-primary">+ Ny Spelning</strong>.</li>
            <li>Fyll i datum, starttid, spelställe (venue), ort och eventuell biljett- eller Facebook-länk.</li>
            <li>Koppla eventuellt en specifik setlist om ni redan vet ordningen.</li>
            <li>Klicka på <strong>Spara</strong>. Spelningen syns nu omedelbart på startsidan och under <code class="text-secondary">/gigs</code>!</li>
          </ol>
        </div>

        <!-- Scenario B -->
        <div id="sec-scenario-b" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario B</span>
            <h3 class="font-heading text-base">"Inför spelningen – hur fixar vi spellista & scenpapper?"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>Gå till <NuxtLink to="/admin/setlist" class="text-primary font-bold underline">Setlist (/admin/setlist)</NuxtLink>.</li>
            <li>Dra och släpp låtarna i önskad ordning och kontrollera den sammanlagda speltiden.</li>
            <li>Klicka på <strong>Skriv ut scenpapper</strong> – sidan ställer om till ett tydligt, högkontrastigt A4-format med stora låttitlar redo att tejpas på monitorerna.</li>
            <li>Vill ni skicka listan i bandchatten? Klicka på <strong>Exportera .txt</strong> för att kopiera en ren textlista.</li>
          </ol>
        </div>

        <!-- Scenario C -->
        <div id="sec-scenario-c" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario C</span>
            <h3 class="font-heading text-base">"Vi hittade på ett fett riff i replokalen!"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>Öppna mobilen och gå till <NuxtLink to="/admin/ideas" class="text-primary font-bold underline">Idébanken (/admin/ideas)</NuxtLink>.</li>
            <li>Tryck på den röda <strong>Spela in</strong>-knappen. Live VU-mätaren visar att mikrofonen tar upp ljudet.</li>
            <li>Klicka på <strong>Tap Tempo</strong> i takt med musiken för att automatiskt fånga BPM och välj tonart.</li>
            <li>Tryck på <strong>Spara</strong> och ge idén ett arbetsnamn. Nu kan alla i bandet lyssna och sakta ner riffet med 0.75x för att öva hemma!</li>
          </ol>
        </div>

        <!-- Scenario D -->
        <div id="sec-scenario-d" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario D</span>
            <h3 class="font-heading text-base">"Jag vill byta lösenord, uppdatera min e-post eller logga in med Google/GitHub/Facebook!"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li><strong>Glömt lösenord:</strong> Gå till inloggningssidan (<NuxtLink to="/admin/login" class="text-primary font-bold underline">/admin/login</NuxtLink>), klicka på <strong class="text-primary">Glömt lösenord?</strong> och fyll i din e-post. Du får en säker återställningslänk i din inkorg giltig i 1 timme.</li>
            <li><strong>Byta lösenord / e-post när du är inloggad:</strong> Gå till <NuxtLink to="/admin/profile" class="text-primary font-bold underline">Min Profil (/admin/profile)</NuxtLink> genom att klicka på ditt namn uppe till höger. Där byter du e-post och lösenord direkt.</li>
            <li><strong>Social inloggning:</strong> Logga först in på ett befintligt administratörskonto. På profilsidan klickar du på <strong>+ Koppla</strong> bredvid Google, GitHub eller Facebook och bekräftar hos leverantören i samma webbläsare. Därefter kan just det kontot användas för inloggning.</li>
            <li>En matchande e-postadress eller ett användarnamn ger inte automatiskt åtkomst och nya administratörer skapas inte via social inloggning. Ett socialt konto kan inte kopplas till flera administratörer. Vill du byta konto hos en tjänst måste den gamla kopplingen först tas bort; säkerställ att du har en annan fungerande inloggning innan du kopplar från.</li>
            <li>Har ett äldre konto ingen fungerande koppling eller inget lösenord? Kontakta en administratör för identitetskontroll och säker återställning. Befintliga kopplingar kan ha skapats automatiskt tidigare och bör granskas.</li>
          </ol>
        </div>

        <!-- Scenario E -->
        <div id="sec-scenario-e" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario E</span>
            <h3 class="font-heading text-base">"Ett fan har skickat in en bild – hur granskar jag eller spärrar olämpligt innehåll?"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>När en besökare laddar upp ett foto till Fan Central får ni en Discord-notis (om detta är aktiverat i <NuxtLink to="/admin/settings" class="text-primary font-bold underline">Inställningar</NuxtLink>) och admin-menyn visar en röd siffra vid <NuxtLink to="/admin/fancentral" class="text-primary font-bold underline">Fan Central</NuxtLink>.</li>
            <li>Gå till <strong>Granskningskö (Staging)</strong> på sidan <NuxtLink to="/admin/fancentral" class="text-primary font-bold underline">/admin/fancentral</NuxtLink>.</li>
            <li>Här ser du bilden, vem som skickat in den, kommentar, var och när bilden togs. Du kan välja nålfärg och vinkel om du vill finslipa presentationen.</li>
            <li>Klicka på <strong>✓ Godkänn & Nåla upp</strong> för att publicera bilden på korktavlan direkt.</li>
            <li>Är bilden olämplig eller spam? Klicka på <strong>🚫 Spärra e-post</strong>. Detta avvisar bilden och spärrar e-postadressen så personen inte kan ladda upp mer. Du kan när som helst se eller häva spärrar under fliken <strong>Spärrade e-postadresser</strong>.</li>
          </ol>
        </div>

        <!-- Scenario F -->
        <div id="sec-scenario-f" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario F</span>
            <h3 class="font-heading text-base">"En arrangör eller festival ber om presskit, scenplot eller teknisk rider!"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>Hänvisa arrangören eller ljudteknikern direkt till <NuxtLink to="/epk" target="_blank" class="text-primary font-bold underline">det7egunget.se/epk</NuxtLink>. Den finns även länkad i sidfoten och på boknings-/kontaktsidan.</li>
            <li><strong>Komplett ZIP-paket med 1 klick:</strong> Arrangören kan klicka på <strong>📦 Komplett Presskit (.zip)</strong> för att ladda ner ett färdigt arkiv med samtliga högupplösta pressfoton (300 DPI), logotyper, PDF-affischmallar och en tydlig instruktionstext (README).</li>
            <li><strong>Presstext & Logotyper:</strong> Arrangören kan med ett klick kopiera både kort och lång officiell presstext till programblad och festivalprogram, samt ladda ner logotyper och enskilda foton.</li>
            <li><strong>Hantera pressbilder & PDF-dokument:</strong> Gå till <NuxtLink to="/admin/gallery" class="text-primary font-bold underline">Galleri (/admin/gallery)</NuxtLink>. Under fliken <strong>⭐ Presskit / Foton</strong> växlar du med ett klick vilka bilder som ingår. Under fliken <strong>📄 Arrangörsdokument / PDF</strong> kan ni ladda upp tryckfärdiga affischer (A3), avtalsbilagor eller pressmeddelanden som omedelbart blir nedladdningsbara för arrangören.</li>
            <li><strong>Ljudtekniker:</strong> Under fliken <em>Teknisk Rider & Scenplot</em> finns en visuell scenöversikt (placering av de 4 musikerna, monitorer och 230V strömuttag) samt en komplett 13-kanalers patchlista (input list).</li>
            <li><strong>Utskrift & mejl:</strong> Klicka på <strong>Ladda ner Tech Rider (.txt)</strong> för att snabbt mejla en ren textfil till arrangören, eller <strong>Skriv ut (A4)</strong> för en bläckbesparande svartvit utskrift direkt till mixerbordet.</li>
          </ol>
        </div>

        <!-- Scenario G -->
        <div id="sec-scenario-g" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario G</span>
            <h3 class="font-heading text-base">"Hur skapar vi ett snyggt vinylsingelomslag till en låt i Cover Studio?"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>Gå till <NuxtLink to="/admin/songs" class="text-primary font-bold underline">Låtar (/admin/songs)</NuxtLink> och klicka på <strong>Redigera</strong> på låten, eller skapa en ny.</li>
            <li>Klicka på knappen <strong>🎨 Cover Studio</strong>.</li>
            <li><strong>Välj bildkälla:</strong> Välj ur bandets officiella photoshoot (7 foton), bläddra i sajtens galleri, välj ett eget lokalt foto eller skapa ett motiv med AI (inget laddas upp permanent under förhandsvisningen).</li>
            <li><strong>Blixtsnabb förhandsgranskning:</strong> Omslaget renderas i realtid direkt i webbläsaren med äkta 70-talstypografi, färgpaletter och vinylringseffekt.</li>
            <li><strong>Slumpa & Anpassa:</strong> Klicka på <strong>🎲 Slumpa stil</strong> för att testa olika färg- och typsnittskombinationer, eller <strong>🎲 Slumpa</strong> för ett unikt katalognummer. Klicka på förhandsvisningsbilden för att granska detaljerna i fullskärm.</li>
            <li>Klicka på <strong>✓ Använd omslag</strong> – omslaget läggs som förhandsvisning i låtformuläret och laddas upp till molnet först när du klickar på <strong>Spara låt</strong>!</li>
          </ol>
        </div>

        <!-- Scenario H -->
        <div id="sec-scenario-h" class="bg-base-200/60 p-5 rounded-2xl border border-primary/20 space-y-2">
          <div class="flex items-center gap-2 font-bold text-primary">
            <span class="badge badge-primary badge-sm">Scenario H</span>
            <h3 class="font-heading text-base">"Hur synkar vi låttexten till musiken (LRC/karaoke) i Jukeboxen?"</h3>
          </div>
          <ol class="list-decimal list-inside text-xs sm:text-sm text-base-content/90 space-y-1.5 pl-2">
            <li>Gå till <NuxtLink to="/admin/songs" class="text-primary font-bold underline">Låtar (/admin/songs)</NuxtLink> och redigera en låt som har en ljudfil uppladdad eller länkad.</li>
            <li>Vid fältet <strong>Låttext (svenska)</strong> hittar du två knappar:
              <ul class="list-disc list-inside ml-4 my-1 space-y-0.5 text-xs text-base-content/80">
                <li><strong>✨ AI-synka:</strong> Låter Gemini AI analysera texten och generera färdiga tidsstämplar automatiskt med 1 klick. Hela din text bevaras garanterat till 100% (med automatisk token-expansion upp till 8192 tokens och fallback-skydd mot avklippt text). Om du vill gå tillbaka finns en <strong>↩ Återställ originaltext</strong>-knapp som omedelbart lägger tillbaka din klistrade råtext.</li>
                <li><strong>⏱️ Synka (Tap-to-sync):</strong> Öppnar den inbyggda synkstudion där du stämplar texten manuellt till musiken i realtid.</li>
              </ul>
            </li>
            <li><strong>I Tap-to-sync Studion:</strong> Starta musiken. När sångaren sjunger första ordet på aktuell markerad rad trycker du på <strong>Mellanslag</strong> (eller klickar på den stora stämpelknappen). Raden får en tidsstämpel och studion hoppar direkt till nästa rad.</li>
            <li><strong>Solon & pauser:</strong> Kommer ett gitarr- eller munspelssolo? Klicka på <strong>🎷 Infoga solo / paus</strong> så vet telepromptern att det är paus fram till nästa vers. Råkade du trycka fel? Klicka på <strong>↩ Ångra</strong> för att backa en rad.</li>
            <li>Klicka på <strong>Spara & Använd</strong> och spara sedan låten. Nu rullar texten synkroniserat i jukeboxen med intro- och solomarkörer, och besökare kan klicka på valfri rad för att hoppa direkt i låten!</li>
          </ol>
        </div>
      </div>
    </section>

    <!-- Sektion 6: Teknisk Drift -->
    <section id="sec-drift" class="space-y-4 pt-4">
      <div class="flex items-center gap-2 border-b border-primary/30 pb-2">
        <span class="text-xl">☁️</span>
        <h2 class="font-heading text-xl sm:text-2xl text-primary font-bold">6. Teknisk Drift & Bra att veta</h2>
      </div>

      <div class="bg-base-200/50 p-5 sm:p-6 rounded-2xl border border-primary/20 text-xs sm:text-sm space-y-3 leading-relaxed">
        <p>
          Webbplatsen är byggd med modern teknik (Nuxt 4, Vue 3, Tailwind CSS & DaisyUI) som ger blixtsnabb prestanda och hög driftsäkerhet.
        </p>
        <ul class="space-y-2 list-disc list-inside text-base-content/85">
          <li><strong>Databas & Säkerhet:</strong> Drivs av Turso (krypterad SQLite i molnet). Ändringar sparas omedelbart och är skyddade med säker inloggning.</li>
          <li><strong>Garanterad Dataintegritet (Prod-skydd):</strong> Produktionsdatabasen på Vercel/Turso kan aldrig skrivas över eller rensas vid driftsättning. Schemauppdateringar (nya tabeller och fält) sker icke-destruktivt, och befintliga rader bevaras alltid 100%.</li>
          <li><strong>Säker Utveckling & Backup (Pull):</strong> Utvecklare kan ladda ner skarp produktionsdata till lokal utveckling med <code class="text-secondary font-mono text-xs">pnpm db:pull-remote</code> (skapar automatisk lokal säkerhetskopia). För schemauppdateringar används <code class="text-secondary font-mono text-xs">pnpm db:migrate-remote</code> helt utan risk för dataförlust.</li>
          <li><strong>Automatiserade Testsviter för Alla Spara- & Uppdateringsflöden:</strong> Projektet har två kompletta testsviter för att förhindra regressioner:
            <ul class="pl-6 pt-1 space-y-1 list-circle text-xs text-base-content/75 font-mono">
              <li><code class="text-secondary font-bold">pnpm test:endpoints</code> – Testar samtliga 17 API-endpoints direkt mot backend (skapa, redigera, spara, autentisering, städning).</li>
              <li><code class="text-secondary font-bold">pnpm test:ui</code> – Kör fullständiga end-to-end webbläsartester (Playwright/Chrome) för gränssnittet (bandmedlemmar, gig, låtar, setlist, inställningar, hashtags, kontaktformulär).</li>
              <li><code class="text-secondary font-bold">pnpm test:all</code> – Kör både API- och UI-testsviterna i följd.</li>
            </ul>
          </li>
          <li><strong>Automatisk CI & Git Pre-commit Spärr (Regressionsskydd):</strong> En Git pre-commit-hook (<code class="text-secondary font-mono text-xs">.githooks/pre-commit</code>) och GitHub Actions CI-pipeline (<code class="text-secondary font-mono text-xs">.github/workflows/ci.yml</code>) körs automatiskt vid varje commit och pull request. Om någon sparfunktion någonsin skulle sluta fungera avbryts åtgärden omedelbart för att förhindra att trasig kod når produktion.</li>
          <li><strong>Realtidsuppdateringar i Admin & Cache-skydd:</strong> Samtliga administrationssidor använder dubbelspärr mot webbläsarcachning (<code class="text-secondary font-mono text-xs">Cache-Control: no-store, no-cache</code>) så att sparade ändringar på bandmedlemmar, gig, låtar och setlists alltid syns omedelbart och består vid omladdning.</li>
          <li><strong>Hosting & Lagring (Vercel Blob Client Uploads):</strong> Sidan driftas på Vercels globala servrar med automatisk SSL-kryptering (HTTPS). Ljudfiler och stora mediefiler upp till 50 MB laddas upp direkt från webbläsaren till Vercel Blob via säkrade engångstoken, vilket kringgår Vercels serverless-gräns på 4.5 MB och ger blixtsnabb uppladdning med realtidsprocent och tydliga felmeddelanden på svenska.</li>
          <li><strong>Bildanvändning:</strong> Ett enda bildfält i galleriet kan visa samma foto även på bandsidan och i presskitet. Antalet registrerade bildfält säger därför inte hur många sidor som visar bilden. En nolla i registret betyder inte säkert att bilden är oanvänd.</li>
          <li><strong>Trygg återhämtning vid uppladdning & affischkonflikter:</strong> Om nätet strular, låt fönstret vara öppet och försök igen med samma fil. Vid massuppladdning kan en bild redan vara uppladdad fast den inte syns i galleriet än. Försök igen i samma kö så återanvänds bilden. Om spelningen har ändrats medan du gjort affischen har du kvar ditt utkast. Läs in senaste spelningen och kontrollera uppgifterna, eller välj att spara din affisch ändå. Att spara affischen och att publicera en Story är två separata åtgärder.</li>
          <li><strong>Nyhetsbrev & E-post:</strong> Formulär på sajten skickar bekräftelser och sparar prenumeranter via Brevo.</li>
          <li><strong>Ingen kod i vardagen:</strong> Allt innehåll uppdateras via detta administrationsgränssnitt!</li>
        </ul>
      </div>
    </section>
  </div>
</template>
