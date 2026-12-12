export interface AdminHelpTopic {
  title: string
  summary: string
  bullets?: string[]
  sectionId: string
  sectionLabel?: string
}

export type AdminHelpTopicKey =
  | 'songs-audio-upload'
  | 'songs-lrc-sync'
  | 'songs-cover-studio'
  | 'ai-translate'
  | 'gigs-poster-studio'
  | 'gigs-social-share'
  | 'gigs-setlist'
  | 'ideas-recorder'
  | 'ideas-tap-tempo'
  | 'gallery-epk'
  | 'gallery-batch'
  | 'epk-documents'
  | 'fancentral-moderation'
  | 'analytics-radar'
  | 'analytics-discord'
  | 'settings-mock-mode'
  | 'pwa-offline'

export const ADMIN_HELP_TOPICS: Record<AdminHelpTopicKey, AdminHelpTopic> = {
  'songs-audio-upload': {
    title: 'Ljuduppladdning (upp till 50 MB)',
    summary: 'Ladda upp MP3, WAV, M4A, OGG eller FLAC direkt från webbläsaren till Vercel Blob med realtidsprocent.',
    bullets: [
      'Kringgår servergränsen på 4,5 MB via säkra engångstoken.',
      'Uppladdade spår kan spelas direkt på vinylskivspelaren i Jukeboxen.',
    ],
    sectionId: 'sec-admin-songs',
    sectionLabel: 'Låtar & Repertoar',
  },
  'songs-lrc-sync': {
    title: 'Synka låttext till Jukeboxen (LRC)',
    summary: 'Tidsstämpla textrader så att Jukeboxens teleprompter rullar exakt i takt med sången.',
    bullets: [
      '✨ AI-synka: Gemini AI sätter tidsstämplar med 1 klick och bevarar 100 % av din text.',
      '⏱️ Tap-to-sync: Tryck Mellanslag vid varje ny textrad och lägg in solopauser vid behov.',
    ],
    sectionId: 'sec-arbetsfloden',
    sectionLabel: 'Steg-för-steg: LRC-synk',
  },
  'songs-cover-studio': {
    title: 'Cover Studio (7" Vinylsingelomslag)',
    summary: 'Skapa autentiska 70-tals singelomslag med bandnamn, titel, vinylringseffekt och slumpat katalognummer.',
    bullets: [
      'Välj motiv ur bandets 7 photoshoot-bilder, galleriet, eget foto eller Gemini AI.',
      'Klicka "Använd omslag" för att spara och koppla bilden direkt till låten.',
    ],
    sectionId: 'sec-arbetsfloden',
    sectionLabel: 'Steg-för-steg: Cover Studio',
  },
  'ai-translate': {
    title: '1-klicks AI-översättning',
    summary: 'Översätter automatiskt den svenska texten till naturlig engelska med rätt blues- och musikterminologi.',
    bullets: [
      'Fyll i det svenska fältet först och klicka på knappen så fylls det engelska fältet i.',
      'Du kan fritt justera översättningen manuellt innan du sparar.',
      'Texten skickas externt till Google Gemini (eller MyMemory som reserv för korta texter). Om översättningen misslyckas lämnas befintlig text orörd.',
    ],
    sectionId: 'sec-admin',
    sectionLabel: 'Admin-kontrollrummet',
  },
  'gigs-poster-studio': {
    title: 'Vintage Affisch-studio & Officiell Affisch',
    summary: 'Designa konsertaffischer i 5 retrostilar (bl.a. Retro Sunburst) och 3 format (Affisch 3:4, Story 9:16, Kvadrat).',
    bullets: [
      'Välj mellan 7 handplockade vintage-typsnitt med fullt Å/Ä/Ö-stöd.',
      '💾 Spara som officiell affisch gör den klickbar på biljetten för alla besökare.',
      '🚀 Publicera Story sänder affischen direkt till FB & IG Story (24h).',
    ],
    sectionId: 'sec-admin-gigs',
    sectionLabel: 'Spelningar & Affisch-studio',
  },
  'gigs-social-share': {
    title: 'Dela till Facebook & Instagram',
    summary: 'Publicera färdiga inlägg med valda officiella hashtags direkt till bandets kanaler.',
    bullets: [
      'Kräver permanent FB_PAGE_ACCESS_TOKEN i miljövariablerna för skarp publicering.',
      'Kan provköras säkert med Testläge (Mock Mode) påslaget i Inställningar.',
    ],
    sectionId: 'sec-admin-gigs',
    sectionLabel: 'Spelningar & Social delning',
  },
  'gigs-setlist': {
    title: 'Gigens egen låtlista (Setlist)',
    summary: 'Bygg Set 1, Set 2 och Extranummer specifikt för denna spelning direkt ur er befintliga repertoar.',
    bullets: [
      'Lägg till låtar med 1 klick från rullistan eller skriv in engångslåtar fritt.',
    ],
    sectionId: 'sec-admin-setlist',
    sectionLabel: 'Setlist & Scenpapper',
  },
  'ideas-recorder': {
    title: 'Replokalsbandspelare & Röstmemon',
    summary: 'Spela in riff och jam direkt i mobilen eller datorn med live VU-mätare och vågform.',
    bullets: [
      'Alla inspelningar i arkivet kan spelas upp i 0.75x tempo för att enkelt planka licks hemma.',
      'Du kan även ladda upp befintliga röstmemon från telefonen.',
    ],
    sectionId: 'sec-admin-ideas',
    sectionLabel: 'Riff- & Idébanken',
  },
  'ideas-tap-tempo': {
    title: 'Tap Tempo & Tonart',
    summary: 'Klicka på Tap-knappen fyra eller fler gånger i takt med riffet så räknas BPM ut automatiskt.',
    sectionId: 'sec-admin-ideas',
    sectionLabel: 'Riff- & Idébanken',
  },
  'gallery-epk': {
    title: 'Presskit (EPK) & Bandsidan',
    summary: 'Styr med 1 klick var varje bild ska synas utöver det vanliga fotogalleriet.',
    bullets: [
      '⭐ EPK: Inkluderar högupplöst foto (300 DPI) på /epk och i arrangörernas nedladdningsbara ZIP-paket.',
      '🎸 Bandsidan: Låter bilden slumpas fram på Om oss-sidan (/about).',
    ],
    sectionId: 'sec-admin-gallery',
    sectionLabel: 'Galleri & Presskit',
  },
  'gallery-batch': {
    title: 'Batch-uppladdning av foton',
    summary: 'Markera eller släpp ett helt album med konsertbilder samtidigt med gemensam ramstil och bildtext.',
    bullets: [
      'Upplösning och 300 DPI-status läses av automatiskt för varje bild.',
    ],
    sectionId: 'sec-admin-gallery',
    sectionLabel: 'Galleri & Batch-uppladdning',
  },
  'epk-documents': {
    title: 'Arrangörsdokument & PDF-bilagor',
    summary: 'Ladda upp tryckfärdiga A3-affischer, scenplot-PDF:er eller pressmeddelanden.',
    bullets: [
      'Aktiva dokument visas direkt på /epk och packas automatiskt in i Komplett Presskit (.zip).',
    ],
    sectionId: 'sec-admin-gallery',
    sectionLabel: 'Galleri & Presskit',
  },
  'fancentral-moderation': {
    title: 'Moderering av Fan Central',
    summary: 'Alla inskickade publikbilder hamnar först i granskningskön innan de syns på korktavlan.',
    bullets: [
      'Välj nålfärg/tejp och vinkel innan du godkänner bilden.',
      '🚫 Spärra e-post avvisar bilden och blockerar avsändaren från framtida uppladdningar.',
    ],
    sectionId: 'sec-admin-fancentral',
    sectionLabel: 'Fan Central & Moderering',
  },
  'analytics-radar': {
    title: 'Arrangörsradar & Spårningslänkar',
    summary: '100 % kakfri förstapartsanalys där inloggade bandmedlemmar och botar filtreras bort automatiskt.',
    bullets: [
      'Arrangörsradarn loggar direkt när någon laddar ner Presskit (.zip) eller Tech Rider.',
      'Använd ?ref=poster på QR-koder och ?ref=fb i inlägg för att mäta exakt kampanjtrafik.',
    ],
    sectionId: 'sec-admin-analytics',
    sectionLabel: 'Besöksstatistik & Publikpuls',
  },
  'analytics-discord': {
    title: 'Visuell Statistikrapport till Discord',
    summary: 'Skickar ett högupplöst dashboard-kort (PNG) med grafer, topplåtar och trafik till er Discord-kanal.',
    bullets: [
      'Körs automatiskt varje natt kl. 04:00 UTC via dygnscron (om påslaget) eller direkt med knappen här.',
    ],
    sectionId: 'sec-admin-analytics',
    sectionLabel: 'Discord-statistikrapport',
  },
  'settings-mock-mode': {
    title: 'Testläge (Mock Mode) för Sociala Medier',
    summary: 'När Testläge är aktiverat simuleras delningar till Facebook & Instagram utan att något publiceras skarpt.',
    bullets: [
      'Perfekt när ni vill testa affischer, bildtexter och hashtags i lugn och ro.',
    ],
    sectionId: 'sec-admin-settings',
    sectionLabel: 'Inställningar & Notiser',
  },
  'pwa-offline': {
    title: 'Installera Gunget Admin som app',
    summary: 'Installera Admin på hemskärmen eller skrivbordet för att öppna adminpanelen som en fristående app (kräver internetuppkoppling).',
    bullets: [
      'Välj Installera admin i adminhuvudet, mobilmenyn eller under Min profil.',
      'På iPhone/iPad: öppna i Safari → Dela → Lägg till på hemskärmen.',
    ],
    sectionId: 'sec-admin-pwa',
    sectionLabel: 'Admin som app',
  },
}
