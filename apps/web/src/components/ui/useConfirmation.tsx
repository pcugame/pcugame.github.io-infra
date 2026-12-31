import { useState, type ComponentProps } from 'react';
import { ConfirmationDialog } from './ConfirmationDialog';

type Confirmation = Omit<ComponentProps<typeof ConfirmationDialog>, 'onClose' | 'busy'>;

/** Keep the exact target shown to the user, even when a background refetch reorders the list. */
export function useConfirmation() {
	const [pending, requestConfirmation] = useState<Confirmation | null>(null);
	const confirmation = pending && (
		<ConfirmationDialog {...pending}
			onClose={() => requestConfirmation(null)}
			onConfirm={() => {
				requestConfirmation(null);
				pending.onConfirm();
			}}
		/>
	);
	return { requestConfirmation, confirmation };
}
