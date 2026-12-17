Component({
  methods: {
    onClose() {
      this.triggerEvent('close')
    },
    stopPropagation() {}
  }
})
