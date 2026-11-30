import { useToast, type ToasterToast } from "@/hooks/use-toast";
import {
    Toast,
    ToastClose,
    ToastDescription,
    ToastProvider,
    ToastTitle,
    ToastViewport,
} from "@/components/ui/toast";

export interface ToasterProps {
    /** Rewrites a toast just before it is shown, e.g. to replace raw errors. */
    mapToast?: (toast: ToasterToast) => ToasterToast;
}

export function Toaster({ mapToast }: ToasterProps = {}) {
    const { toasts } = useToast();

    return (
        <ToastProvider>
            {toasts.map(function (toast) {
                const { id, title, description, action, ...props } = mapToast
                    ? mapToast(toast)
                    : toast;
                return (
                    <Toast key={id} {...props}>
                        <div className="grid gap-1">
                            {title && <ToastTitle>{title}</ToastTitle>}
                            {description && (
                                <ToastDescription>
                                    {description}
                                </ToastDescription>
                            )}
                        </div>
                        {action}
                        <ToastClose />
                    </Toast>
                );
            })}
            <ToastViewport />
        </ToastProvider>
    );
}
