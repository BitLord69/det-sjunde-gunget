<script setup lang="ts">
defineProps<{
  isPlaying: boolean
  needleAngle: number
  song?: {
    title?: string
    code?: string
    side?: string
  } | null
}>()
</script>

<template>
  <div class="flex items-center justify-center relative py-2 w-full min-w-0">
    <!-- Vacuum Tubes Behind Record -->
    <div class="absolute -top-3 left-4 flex items-center gap-2.5 opacity-90 z-0 pointer-events-none">
      <div
        v-for="i in 3"
        :key="i"
        class="w-3.5 h-9 rounded-t-full bg-gradient-to-t from-amber-600 via-amber-400 to-transparent border border-amber-400/40 transition-all duration-300 shadow-[0_0_12px_rgba(245,158,11,0.6)]"
        :class="isPlaying ? 'animate-pulse' : 'opacity-40'"
      />
    </div>

    <!-- Turntable Chassis / Plinth Deck (scales proportionally below 256px while preserving 1:1 ratio & tonearm relationship) -->
    <div class="relative w-full max-w-[16rem] sm:max-w-[20rem] aspect-square rounded-3xl bg-gradient-to-br from-[#1c140e] via-[#100b08] to-[#080503] border-2 border-primary/40 shadow-2xl p-3 flex items-center justify-center overflow-visible z-10">
      <!-- Metallic edge inlay -->
      <div class="absolute inset-1.5 rounded-2xl border border-primary/20 pointer-events-none" />

      <!-- 45 RPM Vinyl Platter (offset to the left) -->
      <div class="relative w-[76%] h-[76%] rounded-full bg-[#0d0907] border-4 border-stone-800/90 shadow-2xl flex items-center justify-center -translate-x-[5%]">
        <!-- 45 RPM Vinyl Record -->
        <div
          class="w-[92%] h-[92%] rounded-full bg-[#0a0a0a] border-2 border-neutral-700/60 shadow-xl flex items-center justify-center relative transition-transform"
          :class="isPlaying ? 'animate-spin' : ''"
          :style="{ animationDuration: '3.5s' }"
        >
          <!-- Vinyl Grooves Rings -->
          <div class="absolute inset-2 rounded-full border border-white/5 pointer-events-none" />
          <div class="absolute inset-5 rounded-full border border-white/10 pointer-events-none" />
          <div class="absolute inset-8 rounded-full border border-white/5 pointer-events-none" />
          <div class="absolute inset-12 rounded-full border border-white/10 pointer-events-none" />

          <!-- Record Center Label (Perfect Circle) -->
          <div class="w-[45%] h-[45%] aspect-square flex-shrink-0 rounded-full bg-gradient-to-tr from-secondary via-primary to-secondary text-neutral p-1.5 shadow-md flex flex-col items-center justify-center text-center">
            <span class="text-[7px] sm:text-[8px] font-mono font-bold tracking-tighter">DET 7<span class="lowercase">:e</span> GUNGET</span>
            <span class="text-[9px] sm:text-[10px] font-heading font-black truncate max-w-[85%] leading-none my-0.5">
              {{ song?.title || '45 RPM' }}
            </span>
            <span class="text-[6px] sm:text-[7px] font-mono font-bold text-neutral/80">
              {{ song?.code || 'A1' }} • SIDE {{ song?.side || 'A' }}
            </span>
            <div class="w-2.5 h-2.5 rounded-full bg-neutral mt-0.5" />
          </div>
        </div>
      </div>

      <!-- Tonearm Pivot Base & Arm Assembly (Outside Platter on Top-Right of Deck) -->
      <div class="absolute top-[6%] right-[6%] w-[15%] h-[15%] flex items-center justify-center z-30 pointer-events-none">
        <!-- Round Metal Base Gimbal -->
        <div class="w-full h-full rounded-full bg-gradient-to-br from-stone-300 via-stone-600 to-stone-900 border-2 border-amber-500/50 shadow-xl flex items-center justify-center relative">
          <div class="w-[42%] h-[42%] rounded-full bg-stone-900 border border-amber-400/50 shadow-inner" />

          <!-- Tone-Arm pivoting precisely from center of this round base -->
          <div
            class="absolute top-1/2 left-1/2 -translate-x-1/2 origin-top w-2 h-[360%] transition-transform z-20"
            :style="{
              transform: `translateX(-50%) rotate(${needleAngle}deg)`,
              transitionDuration: isPlaying ? '400ms' : '800ms',
              transitionTimingFunction: 'cubic-bezier(0.25, 1, 0.5, 1)'
            }"
          >
            <!-- Counterweight behind pivot -->
            <div class="w-4 h-5 -top-4 -left-1 absolute bg-gradient-to-b from-stone-400 via-stone-600 to-stone-800 rounded-sm shadow border border-stone-500/40" />

            <!-- Tone-arm metal shaft -->
            <div class="w-1.5 h-full mx-auto bg-gradient-to-b from-stone-100 via-stone-400 to-stone-600 rounded-full shadow-lg" />

            <!-- Cartridge & Stylus head -->
            <div class="w-4 h-6 bg-gradient-to-b from-primary to-amber-700 rounded-sm -bottom-2 -left-1 absolute shadow-lg border border-black/60 flex items-center justify-center">
              <div v-if="isPlaying" class="w-1 h-1 rounded-full bg-amber-200 animate-ping opacity-60" />
            </div>
          </div>
        </div>
      </div>

      <!-- Tonearm Rest Clip on Deck (under parked needle at 0deg) -->
      <div class="absolute bottom-[15%] right-[11%] w-3 h-5 border-l-2 border-r-2 border-t-2 border-stone-400/50 rounded-t pointer-events-none opacity-60 z-10" />
    </div>
  </div>
</template>
