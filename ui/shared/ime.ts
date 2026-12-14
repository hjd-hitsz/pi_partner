export interface ImeKeyLikeEvent {
	key: string;
	code?: string;
	isComposing?: boolean;
	keyCode?: number;
	which?: number;
}

export interface ImeGuardOptions {
	now?: () => number;
	postEndWindowMs?: number;
}

export interface ImeGuard {
	readonly isComposing: boolean;
	onCompositionStart: () => void;
	onCompositionEnd: () => void;
	onBlur: () => void;
	onPointerSubmitIntent: () => void;
	isComposingEvent: (e: { isComposing?: boolean }) => boolean;
	shouldBlockEnterKey: (e: ImeKeyLikeEvent) => boolean;
	shouldBlockEscape: (e: ImeKeyLikeEvent) => boolean;
	shouldBlockFormSubmit: () => boolean;
}

export interface ImeInputTarget {
	value: string;
	addEventListener(type: string, listener: (event: any) => void): void;
}

export function createImeGuard(options?: ImeGuardOptions): ImeGuard {
	const now = options?.now ?? (() => Date.now());
	const postEndWindowMs = options?.postEndWindowMs ?? 50;

	let composing = false;
	let lastCompositionEndAt = -Infinity;
	let suppressSubmitUntil = -Infinity;

	function isImeProcessedKey(e: ImeKeyLikeEvent): boolean {
		return composing || Boolean(e.isComposing) || e.keyCode === 229 || e.which === 229 || e.key === "Process";
	}

	return {
		get isComposing(): boolean {
			return composing;
		},

		onCompositionStart(): void {
			composing = true;
			suppressSubmitUntil = -Infinity;
		},

		onCompositionEnd(): void {
			composing = false;
			lastCompositionEndAt = now();
		},

		onBlur(): void {
			composing = false;
		},

		onPointerSubmitIntent(): void {
			suppressSubmitUntil = -Infinity;
		},

		isComposingEvent(e: { isComposing?: boolean }): boolean {
			return composing || Boolean(e.isComposing);
		},

		shouldBlockEnterKey(e: ImeKeyLikeEvent): boolean {
			const isEnter = e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter";
			if (!isEnter) return false;
			if (isImeProcessedKey(e) || now() - lastCompositionEndAt <= postEndWindowMs) {
				suppressSubmitUntil = now() + 100;
				return true;
			}
			suppressSubmitUntil = -Infinity;
			return false;
		},

		shouldBlockEscape(e: ImeKeyLikeEvent): boolean {
			if (e.key !== "Escape") return false;
			return isImeProcessedKey(e) || now() - lastCompositionEndAt <= postEndWindowMs;
		},

		shouldBlockFormSubmit(): boolean {
			if (composing) return true;
			if (now() <= suppressSubmitUntil) {
				suppressSubmitUntil = -Infinity;
				return true;
			}
			return false;
		},
	};
}

export function bindImeInput(options: {
	input: ImeInputTarget;
	guard: ImeGuard;
	onValueChange: (value: string) => void;
	blockEnter?: boolean;
}): void {
	const { input, guard, onValueChange, blockEnter = true } = options;

	input.addEventListener("compositionstart", () => {
		guard.onCompositionStart();
	});

	input.addEventListener("compositionend", () => {
		guard.onCompositionEnd();
		onValueChange(input.value);
	});

	input.addEventListener("blur", () => {
		guard.onBlur();
	});

	input.addEventListener("input", (e: { isComposing?: boolean }) => {
		if (guard.isComposingEvent(e)) return;
		onValueChange(input.value);
	});

	if (blockEnter) {
		input.addEventListener("keydown", (e: ImeKeyLikeEvent & { preventDefault?: () => void }) => {
			if (guard.shouldBlockEnterKey(e) && !e.isComposing && !guard.isComposing) {
				e.preventDefault?.();
			}
		});
	}
}
