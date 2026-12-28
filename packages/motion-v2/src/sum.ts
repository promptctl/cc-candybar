// Neumaier summation keeps small contributions when larger signed terms
// cancel. The caller determines the ordering required by its domain.
export class Sum {
  #sum = 0;
  #correction = 0;
  add(term: number) {
    const sum = this.#sum;
    const next = sum + term;
    this.#correction +=
      Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
    this.#sum = next;
  }
  get value() {
    return this.#sum + this.#correction;
  }
}
