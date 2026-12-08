export default defineNuxtRouteMiddleware(async () => {
  const { fetchUser } = useAdminAuth()
  const user = await fetchUser()

  if (!user) {
    return navigateTo('/admin/login')
  }
})
