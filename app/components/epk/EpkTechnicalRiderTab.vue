<script setup lang="ts">
export interface EpkChannelRow {
  ch: string
  source: string
  sourceEn: string
  mic: string
  stand: string
  standEn: string
  notes: string
  notesEn: string
}

defineProps<{
  channelList: EpkChannelRow[]
}>()

const { t, locale } = useI18n()
</script>

<template>
  <div class="space-y-10">
    <!-- 1. Visual Stage Plot Graphic Box -->
    <div class="bg-base-100/50 p-6 sm:p-7 rounded-2xl border border-primary/20 space-y-6">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-primary/20 pb-4">
        <div>
          <span class="text-xs uppercase font-bold text-secondary tracking-widest block font-mono">STAGE PLOT • 4 MUSIKER</span>
          <h2 class="font-heading text-2xl sm:text-3xl text-primary font-bold">{{ t('epk.stage_plot_title') }}</h2>
        </div>
        <div class="text-xs font-mono text-base-content/70">
          {{ t('epk.stage_plot_subtitle') }}
        </div>
      </div>

      <!-- The Interactive Stage Surface Canvas -->
      <div class="relative bg-gradient-to-b from-[#1c140e] via-[#120d09] to-[#0a0705] text-amber-50 rounded-2xl p-6 sm:p-10 border-4 border-[#3a281c] shadow-inner overflow-hidden">
        <!-- Stage Wall Marker (Top) -->
        <div class="text-center font-mono text-xs uppercase tracking-widest text-amber-200/50 pb-6 border-b border-amber-500/20">
          {{ t('epk.stage_back') }}
        </div>

        <!-- Musician Positions Grid -->
        <div class="my-8 grid grid-cols-1 md:grid-cols-3 gap-8 items-center relative z-10">
          <!-- Stage Right (Audience Left): Bosse (Bass) -->
          <div class="bg-[#241a12]/90 border-2 border-amber-600/40 rounded-xl p-5 text-center shadow-lg space-y-3 relative group hover:border-amber-400 transition-colors">
            <div class="absolute -top-3 left-4 badge badge-xs badge-neutral border-amber-500/40 text-[10px] font-mono uppercase whitespace-nowrap">
              {{ locale === 'en' ? 'Stage Right' : 'Scen Höger' }}
            </div>
            <div class="w-14 h-14 mx-auto rounded-full bg-amber-950/80 border border-amber-500/60 flex items-center justify-center text-2xl shadow">
              🎸
            </div>
            <div>
              <h4 class="font-heading text-lg font-bold text-amber-400">{{ t('epk.pos_bosse') }}</h4>
              <p class="text-xs text-amber-100/75 mt-1 leading-relaxed">
                {{ t('epk.pos_bosse_desc') }}
              </p>
            </div>
            <div class="flex items-center justify-center gap-2 pt-2 border-t border-amber-500/20 text-[10px] font-mono flex-wrap">
              <span class="badge badge-xs bg-amber-600/20 text-amber-300 border-amber-600/40">⚡ {{ t('epk.power_badge') }}</span>
              <span class="badge badge-xs bg-blue-600/20 text-blue-300 border-blue-600/40">🔊 AUX 3 (Monitor)</span>
              <span class="badge badge-xs bg-emerald-600/20 text-emerald-300 border-emerald-600/40">DI Box</span>
            </div>
          </div>

          <!-- Center Column: Jonas (Drums back) & Janis (Lead front) -->
          <div class="space-y-8">
            <!-- Jonas Drums (Center Back) -->
            <div class="bg-[#241a12]/90 border-2 border-amber-600/40 rounded-xl p-5 text-center shadow-lg space-y-3 relative group hover:border-amber-400 transition-colors">
              <div class="absolute -top-3 left-4 badge badge-xs badge-neutral border-amber-500/40 text-[10px] font-mono uppercase whitespace-nowrap">
                {{ locale === 'en' ? 'Upstage Center' : 'Center Bak' }}
              </div>
              <div class="w-14 h-14 mx-auto rounded-full bg-amber-950/80 border border-amber-500/60 flex items-center justify-center text-2xl shadow">
                🥁
              </div>
              <div>
                <h4 class="font-heading text-lg font-bold text-amber-400">{{ t('epk.pos_jonas') }}</h4>
                <p class="text-xs text-amber-100/75 mt-1 leading-relaxed">
                  {{ t('epk.pos_jonas_desc') }}
                </p>
              </div>
              <div class="flex items-center justify-center gap-2 pt-2 border-t border-amber-500/20 text-[10px] font-mono flex-wrap">
                <span class="badge badge-xs bg-amber-600/20 text-amber-300 border-amber-600/40">⚡ {{ t('epk.power_badge') }}</span>
                <span class="badge badge-xs bg-blue-600/20 text-blue-300 border-blue-600/40">🔊 AUX 4 (Monitor)</span>
                <span class="badge badge-xs bg-neutral text-amber-200/80 border-amber-500/30">Matta 2x2m</span>
              </div>
            </div>

            <!-- Janis Vocals & Harp (Center Front) -->
            <div class="bg-gradient-to-b from-[#332418] to-[#241a12] border-2 border-primary rounded-xl p-5 text-center shadow-2xl space-y-3 relative ring-2 ring-primary/30">
              <div class="absolute -top-3 left-4 badge badge-xs badge-primary text-[10px] font-mono uppercase font-bold whitespace-nowrap">
                {{ locale === 'en' ? 'Front of Stage' : 'Center Fram' }}
              </div>
              <div class="w-16 h-16 mx-auto rounded-full bg-primary/20 border-2 border-primary flex items-center justify-center text-3xl shadow-lg">
                🎙️
              </div>
              <div>
                <h4 class="font-heading text-xl font-bold text-primary">{{ t('epk.pos_janis') }}</h4>
                <p class="text-xs text-amber-100/85 mt-1 leading-relaxed">
                  {{ t('epk.pos_janis_desc') }}
                </p>
              </div>
              <div class="flex items-center justify-center gap-2 pt-2 border-t border-primary/30 text-[10px] font-mono flex-wrap">
                <span class="badge badge-xs bg-amber-600/20 text-amber-300 border-amber-600/40 font-bold">⚡ {{ t('epk.power_badge') }}</span>
                <span class="badge badge-xs bg-blue-600/20 text-blue-300 border-blue-600/40 font-bold">🔊 AUX 1 (Monitor)</span>
                <span class="badge badge-xs bg-primary/20 text-primary border-primary/40 font-bold">Shure 55SH Mic</span>
              </div>
            </div>
          </div>

          <!-- Stage Left (Audience Right): Marcus (Guitar) -->
          <div class="bg-[#241a12]/90 border-2 border-amber-600/40 rounded-xl p-5 text-center shadow-lg space-y-3 relative group hover:border-amber-400 transition-colors">
            <div class="absolute -top-3 left-4 badge badge-xs badge-neutral border-amber-500/40 text-[10px] font-mono uppercase whitespace-nowrap">
              {{ locale === 'en' ? 'Stage Left' : 'Scen Vänster' }}
            </div>
            <div class="w-14 h-14 mx-auto rounded-full bg-amber-950/80 border border-amber-500/60 flex items-center justify-center text-2xl shadow">
              🎸
            </div>
            <div>
              <h4 class="font-heading text-lg font-bold text-amber-400">{{ t('epk.pos_marcus') }}</h4>
              <p class="text-xs text-amber-100/75 mt-1 leading-relaxed">
                {{ t('epk.pos_marcus_desc') }}
              </p>
            </div>
            <div class="flex items-center justify-center gap-2 pt-2 border-t border-amber-500/20 text-[10px] font-mono flex-wrap">
              <span class="badge badge-xs bg-amber-600/20 text-amber-300 border-amber-600/40">⚡ {{ t('epk.power_badge') }}</span>
              <span class="badge badge-xs bg-blue-600/20 text-blue-300 border-blue-600/40">🔊 AUX 2 (Monitor)</span>
              <span class="badge badge-xs bg-amber-600/20 text-amber-300 border-amber-600/40">Tweed Amp</span>
            </div>
          </div>
        </div>

        <!-- Audience / FOH Marker (Bottom) -->
        <div class="text-center font-mono text-xs uppercase tracking-widest text-primary font-bold pt-6 border-t border-primary/30">
          {{ t('epk.stage_front') }}
        </div>
      </div>
    </div>

    <!-- 2. Channel List (Input Patch Sheet) -->
    <div class="stage-card rounded-2xl p-6 sm:p-8 bg-base-200/90 border border-primary/30 shadow-xl space-y-6">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-primary/20 pb-4">
        <div>
          <span class="text-xs uppercase font-bold text-secondary tracking-widest block font-mono">INPUT LIST • 13 CHANNELS</span>
          <h3 class="font-heading text-2xl text-primary font-bold">{{ t('epk.channel_list_title') }}</h3>
        </div>
        <p class="text-xs text-base-content/75 max-w-md">
          {{ t('epk.channel_list_desc') }}
        </p>
      </div>

      <div class="overflow-x-auto rounded-xl border border-primary/20 shadow">
        <table class="table table-sm sm:table-md w-full bg-base-100/80 text-xs sm:text-sm">
          <thead class="bg-neutral text-primary font-heading uppercase text-[11px] tracking-wider">
            <tr>
              <th class="w-12 text-center">{{ t('epk.col_ch') }}</th>
              <th>{{ t('epk.col_instrument') }}</th>
              <th>{{ t('epk.col_mic') }}</th>
              <th>{{ t('epk.col_stand') }}</th>
              <th>{{ t('epk.col_notes') }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-base-content/10 font-sans">
            <tr
              v-for="row in channelList"
              :key="row.ch"
              class="hover:bg-primary/5 transition-colors"
              :class="row.ch === '11' ? 'bg-primary/10 font-medium' : ''"
            >
              <td class="font-mono font-bold text-center text-primary">{{ row.ch }}</td>
              <td class="font-bold text-base-content/95">{{ locale === 'en' ? row.sourceEn : row.source }}</td>
              <td class="text-secondary font-medium">{{ row.mic }}</td>
              <td class="text-base-content/70">{{ locale === 'en' ? row.standEn : row.stand }}</td>
              <td class="text-base-content/80 font-mono text-xs">{{ locale === 'en' ? row.notesEn : row.notes }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 3. Sound, Light & Backline Responsibility Grid -->
    <div class="grid md:grid-cols-2 gap-8">
      <!-- Band Brings -->
      <div class="stage-card rounded-2xl p-6 sm:p-7 bg-base-200/80 border border-primary/25 shadow-lg space-y-4">
        <div class="flex items-center gap-3 border-b border-primary/20 pb-3">
          <span class="text-2xl">🎸</span>
          <div>
            <span class="text-xs font-mono uppercase font-bold text-secondary">Egen Backline</span>
            <h4 class="font-heading text-xl text-primary font-bold">{{ t('epk.backline_band_brings_title') }}</h4>
          </div>
        </div>
        <ul class="space-y-2.5 text-xs sm:text-sm text-base-content/85 list-disc list-inside">
          <li>{{ t('epk.backline_band_brings_1') }}</li>
          <li>{{ t('epk.backline_band_brings_2') }}</li>
          <li>{{ t('epk.backline_band_brings_3') }}</li>
          <li>{{ t('epk.backline_band_brings_4') }}</li>
        </ul>
      </div>

      <!-- Venue Provides -->
      <div class="stage-card rounded-2xl p-6 sm:p-7 bg-base-200/80 border border-primary/25 shadow-lg space-y-4">
        <div class="flex items-center gap-3 border-b border-primary/20 pb-3">
          <span class="text-2xl">🏛️</span>
          <div>
            <span class="text-xs font-mono uppercase font-bold text-secondary">Arrangörens Ansvar</span>
            <h4 class="font-heading text-xl text-primary font-bold">{{ t('epk.backline_venue_provides_title') }}</h4>
          </div>
        </div>
        <ul class="space-y-2.5 text-xs sm:text-sm text-base-content/85 list-disc list-inside">
          <li>{{ t('epk.backline_venue_provides_1') }}</li>
          <li>{{ t('epk.backline_venue_provides_2') }}</li>
          <li>{{ t('epk.backline_venue_provides_3') }}</li>
          <li>{{ t('epk.backline_venue_provides_4') }}</li>
          <li>{{ t('epk.backline_venue_provides_5') }}</li>
        </ul>
      </div>
    </div>
  </div>
</template>
