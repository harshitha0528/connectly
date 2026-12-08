import { defineStore } from 'pinia'
import api from '@/services/api'

export const useAuthStore = defineStore('auth', {
  state: () => ({
    user: null,
    token: localStorage.getItem('token') || null,
  }),

  getters: {
    isAuthenticated: (state) => !!state.token,
  },

  actions: {
    async register({ name, email, password }) {
      await api.post('/auth/register', { name, email, password })
    },

    async login({ email, password }) {
      const { data } = await api.post('/auth/login', { email, password })
      this.token = data.token
      this.user = data.user
      localStorage.setItem('token', data.token)
    },

    async fetchMe() {
      if (!this.token) return
      try {
        const { data } = await api.get('/auth/me')
        this.user = data.user
      } catch {
        this.logout()
      }
    },

    async updateName(name) {
      const { data } = await api.patch('/users/me', { name })
      this.user = { ...this.user, ...data.user }
    },

    async uploadAvatar(file) {
      const form = new FormData()
      form.append('avatar', file)
      const { data } = await api.post('/users/me/avatar', form)
      this.user = { ...this.user, ...data.user }
    },

    async removeAvatar() {
      const { data } = await api.delete('/users/me/avatar')
      this.user = { ...this.user, ...data.user }
    },

    logout() {
      this.token = null
      this.user = null
      localStorage.removeItem('token')
    },
  },
})