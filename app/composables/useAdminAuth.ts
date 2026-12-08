export interface AdminUser {
  id: string
  name: string
  email: string
  username: string
  role: string
  provider: string
  avatarUrl: string | null
}

export const useAdminAuth = () => {
  const adminUser = useState<AdminUser | null>('adminUser', () => null)
  const isLoading = ref(false)
  const authError = ref<string | null>(null)

  const fetchUser = async () => {
    try {
      const data = await $fetch<{ authenticated: boolean; user: AdminUser | null; sessionExpiresAt: string | null }>('/api/auth/me', { cache: 'no-store', timeout: 8000, retry: 0 })
      if (!data.authenticated || !data.user || !data.sessionExpiresAt) {
        adminUser.value = null
        return null
      }
      adminUser.value = data.user
      return data.user
    } catch {
      adminUser.value = null
      return null
    }
  }

  const login = async (identifier: string, password: string) => {
    isLoading.value = true
    authError.value = null
    try {
      const data = await $fetch<{ success: boolean; user: AdminUser }>('/api/auth/login', {
        method: 'POST',
        body: { identifier, password },
      })
      adminUser.value = data.user
      return { success: true, user: data.user }
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string } })?.data?.message || 'Kunde inte logga in. Kontrollera dina uppgifter.'
      authError.value = msg
      return { success: false, error: msg }
    } finally {
      isLoading.value = false
    }
  }

  const changePassword = async (currentPassword: string, newPassword: string) => {
    isLoading.value = true
    authError.value = null
    try {
      const data = await $fetch<{ success: boolean; message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      })
      return { success: true, message: data.message }
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string } })?.data?.message || 'Kunde inte byta lösenord.'
      authError.value = msg
      return { success: false, error: msg }
    } finally {
      isLoading.value = false
    }
  }

  const updateProfile = async (profileData: {
    name?: string
    email?: string
    username?: string
    avatarUrl?: string
  }) => {
    isLoading.value = true
    authError.value = null
    try {
      const data = await $fetch<{ success: boolean; user: AdminUser; message: string }>(
        '/api/auth/profile',
        {
          method: 'PUT',
          body: profileData,
        }
      )
      if (data.user) {
        adminUser.value = data.user
      }
      return { success: true, message: data.message, user: data.user }
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string } })?.data?.message || 'Kunde inte uppdatera profilen.'
      authError.value = msg
      return { success: false, error: msg }
    } finally {
      isLoading.value = false
    }
  }

  const logout = async () => {
    let serverLogoutFailed = false
    try {
      const result = await $fetch<{ revoked: boolean }>('/api/auth/logout', { method: 'POST', timeout: 8000, retry: 0 })
      serverLogoutFailed = result.revoked !== true
    } catch {
      serverLogoutFailed = true
    } finally {
      adminUser.value = null
      const query = new URLSearchParams()
      if (serverLogoutFailed) query.set('serverLogoutFailed', '1')
      await navigateTo(`/admin/login${query.size ? `?${query}` : ''}`)
    }
  }

  return {
    adminUser,
    isLoading,
    authError,
    fetchUser,
    login,
    changePassword,
    updateProfile,
    logout,
  }
}
