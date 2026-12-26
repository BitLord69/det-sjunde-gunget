<script setup lang="ts">
const { t, locale } = useI18n()
const idPrefix = useId()
const showMoreDetails = ref(false)

interface Props {
  compact?: boolean
}

withDefaults(defineProps<Props>(), {
  compact: false,
})

const form = reactive({
  name: '',
  email: '',
  phone: '',
  eventType: 'Klubb / Pub',
  date: '',
  venue: '',
  streetAddress: '',
  postalCode: '',
  city: '',
  website: '',
  message: '',
  honeypot: '',
})

const formSubmitted = ref(false)
const formLoading = ref(false)
// Prevent a native GET with contact details before Vue installs @submit.prevent.
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const formError = ref('')
const fieldErrors = ref<Record<string, string>>({})

const clearFieldError = (fieldName: string) => {
  if (fieldErrors.value[fieldName]) {
    const { [fieldName]: _removed, ...rest } = fieldErrors.value
    fieldErrors.value = rest
  }
  if (Object.keys(fieldErrors.value).length === 0) {
    formError.value = ''
  }
}

const submitBooking = async () => {
  if (form.honeypot) return // bot trap
  formLoading.value = true
  formError.value = ''
  fieldErrors.value = {}

  try {
    const res = await $fetch<{ success: boolean; message?: string }>('/api/contact', {
      method: 'POST',
      body: { ...form },
    })

    if (res?.success) {
      formSubmitted.value = true
    } else {
      formError.value = res?.message || 'Ett fel uppstod när förfrågan skickades.'
    }
  } catch (err: unknown) {
    console.error('[BookingForm] Error:', err)
    fieldErrors.value = {}
    const payload = getFetchErrorPayload(err)

    // Extrahera fältspecifika fel från serverns Zod-validering
    const rawFieldErrors = payload?.fieldErrors
    if (rawFieldErrors && typeof rawFieldErrors === 'object') {
      const messages: string[] = []
      for (const [key, list] of Object.entries(rawFieldErrors)) {
        if (Array.isArray(list) && list.length > 0) {
          fieldErrors.value[key] = String(list[0])
          messages.push(String(list[0]))
        }
      }
      if (messages.length > 0) {
        formError.value = messages.join('. ')
        return
      }
    }

    const errCode = payload?.code
    if (errCode === 'RATE_LIMIT_EXCEEDED') {
      formError.value = t('contact.error_rate_limit')
    } else if (errCode === 'BOOKING_SAVE_FAILED') {
      formError.value = t('contact.error_failed')
    } else {
      formError.value = payload?.message || t('contact.error_validation')
    }
  } finally {
    formLoading.value = false
  }
}

const resetForm = () => {
  form.name = ''
  form.email = ''
  form.phone = ''
  form.eventType = 'Klubb / Pub'
  form.date = ''
  form.venue = ''
  form.streetAddress = ''
  form.postalCode = ''
  form.city = ''
  form.website = ''
  form.message = ''
  form.honeypot = ''
  formSubmitted.value = false
  formError.value = ''
  fieldErrors.value = {}
}
</script>

<template>
  <div class="p-6 sm:p-8 rounded-3xl bg-linear-to-b from-[#f3e9d8] via-[#efe3cf] to-[#eadbc4] dark:from-[#140e0b] dark:via-[#100b08] dark:to-[#0a0705] border-2 border-[#9e631b]/55 dark:border-primary/35 shadow-xl text-[#281f18] dark:text-base-content">
    <form v-if="!formSubmitted" class="space-y-4" @submit.prevent="submitBooking">
      <!-- Honeypot (bot trap — hidden from keyboard & assistive tech) -->
      <input
        v-model="form.honeypot"
        type="text"
        name="company_website"
        class="hidden"
        tabindex="-1"
        aria-hidden="true"
        autocomplete="off"
      >

      <!-- Error Alert -->
      <div v-if="formError" role="alert" aria-live="assertive" class="p-3.5 bg-red-50 dark:bg-error/15 border-2 border-red-600/55 dark:border-error/50 text-red-900 dark:text-error text-xs rounded-xl flex items-center gap-2 font-bold shadow-lg">
        <span class="text-base" aria-hidden="true">⚠️</span>
        <span>{{ formError }}</span>
      </div>

      <!-- Namn & E-post -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label :for="`${idPrefix}-name`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
            {{ t('contact.name_label') }}
          </label>
          <input
            :id="`${idPrefix}-name`"
            v-model="form.name"
            name="name"
            type="text"
            autocomplete="name"
            required
            :aria-invalid="fieldErrors.name ? 'true' : undefined"
            :aria-describedby="fieldErrors.name ? `${idPrefix}-name-error` : undefined"
            :placeholder="t('contact.name_placeholder')"
            class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
            :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.name }"
            @input="clearFieldError('name')"
          >
          <p v-if="fieldErrors.name" :id="`${idPrefix}-name-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
            <span aria-hidden="true">⚠️</span> {{ fieldErrors.name }}
          </p>
        </div>
        <div>
          <label :for="`${idPrefix}-email`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
            {{ t('contact.email_label') }}
          </label>
          <input
            :id="`${idPrefix}-email`"
            v-model="form.email"
            name="email"
            type="email"
            autocomplete="email"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            required
            :aria-invalid="fieldErrors.email ? 'true' : undefined"
            :aria-describedby="fieldErrors.email ? `${idPrefix}-email-error` : undefined"
            :placeholder="t('contact.email_placeholder')"
            class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
            :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.email }"
            @input="clearFieldError('email')"
          >
          <p v-if="fieldErrors.email" :id="`${idPrefix}-email-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
            <span aria-hidden="true">⚠️</span> {{ fieldErrors.email }}
          </p>
        </div>
      </div>

      <!-- Typ av evenemang & Önskat datum -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label :for="`${idPrefix}-event-type`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
            {{ t('contact.event_type_label') }}
          </label>
          <select :id="`${idPrefix}-event-type`" v-model="form.eventType" name="eventType" class="select select-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner">
            <option value="Klubb / Pub">{{ t('contact.event_club') }}</option>
            <option value="Festival">{{ t('contact.event_festival') }}</option>
            <option value="Privatfest">{{ t('contact.event_private') }}</option>
            <option value="Företagsevent">{{ t('contact.event_corporate') }}</option>
          </select>
        </div>
        <div>
          <label :for="`${idPrefix}-date`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
            {{ t('contact.date_label') }}
          </label>
          <input
            :id="`${idPrefix}-date`"
            v-model="form.date"
            name="date"
            type="date"
            :placeholder="t('contact.date_placeholder')"
            class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner"
          >
        </div>
      </div>

      <!-- Stad / Ort -->
      <div>
        <label :for="`${idPrefix}-city`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
          {{ t('contact.city_label') }}
        </label>
        <input
          :id="`${idPrefix}-city`"
          v-model="form.city"
          name="city"
          type="text"
          autocomplete="address-level2"
          :aria-invalid="fieldErrors.city ? 'true' : undefined"
          :aria-describedby="fieldErrors.city ? `${idPrefix}-city-error` : undefined"
          :placeholder="t('contact.city_placeholder')"
          class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
          :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.city }"
          @input="clearFieldError('city')"
        >
        <p v-if="fieldErrors.city" :id="`${idPrefix}-city-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
          <span aria-hidden="true">⚠️</span> {{ fieldErrors.city }}
        </p>
      </div>

      <!-- Meddelande -->
      <div>
        <label :for="`${idPrefix}-message`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
          {{ t('contact.message_label') }}
        </label>
        <textarea
          :id="`${idPrefix}-message`"
          v-model="form.message"
          name="message"
          required
          rows="4"
          :aria-invalid="fieldErrors.message ? 'true' : undefined"
          :aria-describedby="fieldErrors.message ? `${idPrefix}-message-error` : undefined"
          :placeholder="t('contact.message_placeholder')"
          class="textarea textarea-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
          :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.message }"
          @input="clearFieldError('message')"
        />
        <p v-if="fieldErrors.message" :id="`${idPrefix}-message-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
          <span aria-hidden="true">⚠️</span> {{ fieldErrors.message }}
        </p>
      </div>

      <!-- Valfritt Accordion med extra uppgifter -->
      <div
        class="collapse collapse-arrow bg-[#f6eee0] dark:bg-black/40 border border-[#9e631b]/45 dark:border-primary/25 rounded-xl"
        :class="{ 'collapse-open': showMoreDetails || fieldErrors.phone || fieldErrors.venue || fieldErrors.streetAddress || fieldErrors.postalCode || fieldErrors.website }"
      >
        <input
          :id="`${idPrefix}-optional-toggle`"
          v-model="showMoreDetails"
          type="checkbox"
          :aria-label="locale === 'en' ? 'Optional details (phone, venue, address, website)' : 'Valfria uppgifter (telefon, spelställe, adress, webbplats)'"
        >
        <div class="collapse-title text-xs font-bold text-[#523310] dark:text-primary flex items-center gap-2 py-3 min-h-0">
          <IconMapPin class="w-4 h-4 text-[#8c5214] dark:text-primary shrink-0" aria-hidden="true" />
          <span>
            {{
              locale === 'en'
                ? 'Optional details (phone, venue, address, website)'
                : 'Valfria uppgifter (telefon, spelställe, adress, webbplats)'
            }}
          </span>
        </div>
        <div class="collapse-content space-y-3 pt-1">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label :for="`${idPrefix}-phone`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
                {{ t('contact.phone_label') }}
              </label>
              <input
                :id="`${idPrefix}-phone`"
                v-model="form.phone"
                name="phone"
                type="tel"
                autocomplete="tel"
                :aria-invalid="fieldErrors.phone ? 'true' : undefined"
                :aria-describedby="fieldErrors.phone ? `${idPrefix}-phone-error` : undefined"
                :placeholder="t('contact.phone_placeholder')"
                class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
                :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.phone }"
                @input="clearFieldError('phone')"
              >
              <p v-if="fieldErrors.phone" :id="`${idPrefix}-phone-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
                <span aria-hidden="true">⚠️</span> {{ fieldErrors.phone }}
              </p>
            </div>
            <div>
              <label :for="`${idPrefix}-venue`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
                {{ t('contact.venue_label') }}
              </label>
              <input
                :id="`${idPrefix}-venue`"
                v-model="form.venue"
                name="venue"
                type="text"
                autocomplete="organization"
                :aria-invalid="fieldErrors.venue ? 'true' : undefined"
                :aria-describedby="fieldErrors.venue ? `${idPrefix}-venue-error` : undefined"
                :placeholder="t('contact.venue_placeholder')"
                class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
                :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.venue }"
                @input="clearFieldError('venue')"
              >
              <p v-if="fieldErrors.venue" :id="`${idPrefix}-venue-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
                <span aria-hidden="true">⚠️</span> {{ fieldErrors.venue }}
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label :for="`${idPrefix}-street-address`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
                {{ t('contact.street_address_label') }}
              </label>
              <input
                :id="`${idPrefix}-street-address`"
                v-model="form.streetAddress"
                name="streetAddress"
                type="text"
                autocomplete="street-address"
                :aria-invalid="fieldErrors.streetAddress ? 'true' : undefined"
                :aria-describedby="fieldErrors.streetAddress ? `${idPrefix}-street-address-error` : undefined"
                :placeholder="t('contact.street_address_placeholder')"
                class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
                :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.streetAddress }"
                @input="clearFieldError('streetAddress')"
              >
              <p v-if="fieldErrors.streetAddress" :id="`${idPrefix}-street-address-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
                <span aria-hidden="true">⚠️</span> {{ fieldErrors.streetAddress }}
              </p>
            </div>
            <div>
              <label :for="`${idPrefix}-postal-code`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
                {{ t('contact.postal_code_label') }}
              </label>
              <input
                :id="`${idPrefix}-postal-code`"
                v-model="form.postalCode"
                name="postalCode"
                type="text"
                autocomplete="postal-code"
                :aria-invalid="fieldErrors.postalCode ? 'true' : undefined"
                :aria-describedby="fieldErrors.postalCode ? `${idPrefix}-postal-code-error` : undefined"
                :placeholder="t('contact.postal_code_placeholder')"
                class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
                :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.postalCode }"
                @input="clearFieldError('postalCode')"
              >
              <p v-if="fieldErrors.postalCode" :id="`${idPrefix}-postal-code-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
                <span aria-hidden="true">⚠️</span> {{ fieldErrors.postalCode }}
              </p>
            </div>
          </div>

          <div>
            <label :for="`${idPrefix}-website`" class="block text-xs font-bold uppercase tracking-wider text-[#6d4517] dark:text-secondary mb-1">
              {{ t('contact.website_label') }}
            </label>
            <input
              :id="`${idPrefix}-website`"
              v-model="form.website"
              name="website"
              type="url"
              autocomplete="url"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              :aria-invalid="fieldErrors.website ? 'true' : undefined"
              :aria-describedby="fieldErrors.website ? `${idPrefix}-website-error` : undefined"
              :placeholder="t('contact.website_placeholder')"
              class="input input-bordered w-full bg-[#fdfaf3] dark:bg-black/80 text-[#281f18] dark:text-base-content border-[#9e631b]/55 dark:border-primary/40 focus:border-[#9e631b] dark:focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:opacity-60 text-sm shadow-inner transition-colors"
              :class="{ 'border-error! focus:border-error! ring-1 ring-error/50': fieldErrors.website }"
              @input="clearFieldError('website')"
            >
            <p v-if="fieldErrors.website" :id="`${idPrefix}-website-error`" role="alert" class="text-red-800 dark:text-error text-xs font-semibold mt-1 flex items-center gap-1">
              <span aria-hidden="true">⚠️</span> {{ fieldErrors.website }}
            </p>
          </div>
        </div>
      </div>

      <div class="aura aura-lg text-primary rounded-lg w-full">
        <button
          type="submit"
          class="btn btn-primary w-full font-bold shadow-lg shadow-primary/20 text-base cursor-pointer"
          :class="formLoading ? 'loading' : ''"
          :disabled="!mounted || formLoading"
        >
          <span>{{ formLoading ? t('contact.submitting') : t('contact.send_button') }}</span>
        </button>
      </div>
    </form>

    <div v-else class="text-center py-10 space-y-4">
      <span class="text-5xl">🎸</span>
      <h3 class="text-2xl font-heading text-primary font-bold">{{ t('contact.success_msg') }}</h3>
      <p class="text-xs text-base-content/75 max-w-sm mx-auto">
        {{ t('contact.success_subtext') }}
      </p>
      <button type="button" class="btn btn-outline btn-primary btn-sm rounded-full mt-2 cursor-pointer" @click="resetForm">
        {{ t('contact.send_another') }}
      </button>
    </div>
  </div>
</template>
