/**
 * Runs `work` when asked and again at the time it returns (null: nothing left to do).
 * With nothing to do there are no database queries, so a hosted database can sleep.
 */
export function createQueue(name: string, work: () => Promise<Date | null>) {
    let timer: NodeJS.Timeout | undefined;
    let running = false, again = false, started = false, stopped = false, waiting = false;
    async function drain() {
        if (running) { again = true; return; }
        running = true;
        clearTimeout(timer);
        let next: Date | null = null;
        try {
            do { again = false; next = await work(); } while (!stopped && (again || (next && next.getTime() <= Date.now())));
        } catch (error) {
            console.error(`Could not process the ${name} queue:`, (error as Error).name);
            next = new Date(Date.now() + 30_000);
        } finally { running = false; }
        waiting = next !== null;
        if (started && next) {
            timer = setTimeout(() => void drain(), Math.min(3_600_000, Math.max(100, next.getTime() - Date.now())));
            timer.unref();
        }
    }
    return {
        drain,
        /** More work is planned, now or later. */
        busy: () => running || waiting,
        start() { started = true; stopped = false; void drain(); },
        stop() { started = false; stopped = true; clearTimeout(timer); },
    };
}

/** The version changes with every write, so a page can ask "anything new?" without the lists being read again. */
export function createChanges() {
    const boot = Date.now().toString(36);
    let count = 0;
    return { bump() { count++; }, version: () => `${boot}-${count}` };
}
