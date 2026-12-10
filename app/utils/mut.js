class AsyncLockManager {
    #ref;
    #onError;

    constructor(ref, resourceLimits = {}, onError) {
        this.#ref = ref;
        this.#onError = onError;
        this.limits = resourceLimits;
        this.activeLocks = new Map();
        this.waitQueues = new Map();

        const { hooks } = this.limits;

        const safeExecute = (cb) => {
            try { cb?.() } catch (error) { console.warn(error) }
        }

        this.after_execute = safeExecute(hooks?.after_execute);
        this.before_execute = safeExecute(hooks?.before_execute);
    }

    async requestLock(resourceKey, signal) {
        if (signal?.aborted) {
            throw new Error("Lock request aborted");
        }

        const limit = this.limits[resourceKey] !== undefined ? this.limits[resourceKey] : 1;
        const currentActive = this.activeLocks.get(resourceKey) || 0;

        if (currentActive < limit) {
            this.activeLocks.set(resourceKey, currentActive + 1);
            return this._createRelease(resourceKey);
        }

        return new Promise((resolve, reject) => {
            if (!this.waitQueues.has(resourceKey)) {
                this.waitQueues.set(resourceKey, []);
            }

            const queue = this.waitQueues.get(resourceKey);
            const waiter = { resolve, reject };

            if (signal) {
                waiter.onAbort = () => {
                    const currentQueue = this.waitQueues.get(resourceKey);
                    if (currentQueue) {
                        const index = currentQueue.indexOf(waiter);
                        if (index !== -1) {
                            currentQueue.splice(index, 1);
                        }
                    }
                    reject(new Error("Lock request aborted while waiting"));
                };
                signal.addEventListener("abort", waiter.onAbort, { once: true });
                waiter.signal = signal;
            }

            queue.push(waiter);
        });
    }

    _createRelease(resourceKey) {
        let isReleased = false;

        return () => {
            if (isReleased) return;
            isReleased = true;

            const queue = this.waitQueues.get(resourceKey);

            if (queue && queue.length > 0) {
                const nextWaiter = queue.shift();

                if (nextWaiter.signal) {
                    nextWaiter.signal.removeEventListener("abort", nextWaiter.onAbort);
                }

                nextWaiter.resolve(this._createRelease(resourceKey));
            } else {
                const currentActive = this.activeLocks.get(resourceKey);
                this.activeLocks.set(resourceKey, currentActive - 1);
            }
        };
    }

    async schedule(resourceKey, fn, options = {}) {
        const release = await this.requestLock(resourceKey, options.signal);
        try {
            this.before_execute?.();
            return await fn.call(this.#ref, this.#ref);
        }
        catch (error) {
            if (!await this.#onError?.(error))
                throw error;
        }
        finally {
            this.after_execute?.();
            release();
        }
    }


}

module.exports = AsyncLockManager;