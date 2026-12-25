import React from 'react';

interface SkeletonBoxProps {
  className?: string;
}

export const ShimmerBlock: React.FC<SkeletonBoxProps> = ({ className = '' }) => (
  <div
    aria-hidden="true"
    className={`rounded-lg bg-slate-200/80 dark:bg-zinc-800/75 animate-pulse motion-reduce:animate-none ${className}`}
  />
);

export const HeaderBalanceSkeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    aria-hidden="true"
    className={`inline-block shrink-0 rounded-md bg-slate-200/85 dark:bg-zinc-800/80 animate-pulse motion-reduce:animate-none align-middle ${className}`}
  />
);

export const ContactCardsSkeleton: React.FC<{ count?: number }> = ({ count = 4 }) => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading contacts"
    className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3.5 items-start"
  >
    {Array.from({ length: count }).map((_, idx) => (
      <div
        key={idx}
        className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-zinc-800 shadow-xs space-y-3"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <ShimmerBlock className="w-11 h-11 rounded-2xl flex-shrink-0" />
            <div className="space-y-2 min-w-0 flex-1">
              <ShimmerBlock className="h-3.5 w-2/3" />
              <ShimmerBlock className="h-2.5 w-1/3" />
            </div>
          </div>
          <div className="space-y-2 flex flex-col items-end flex-shrink-0">
            <ShimmerBlock className="h-4 w-20" />
            <ShimmerBlock className="h-2.5 w-14" />
          </div>
        </div>
        <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800/80">
          <ShimmerBlock className="h-8 flex-1 rounded-xl" />
          <ShimmerBlock className="h-8 w-20 rounded-xl" />
        </div>
      </div>
    ))}
  </div>
);

export const FeedViewSkeleton: React.FC<{ count?: number }> = ({ count = 4 }) => (
  <div role="status" aria-busy="true" aria-label="Loading transactions" className="space-y-4">
    <div className="flex items-center gap-2 overflow-hidden">
      <ShimmerBlock className="h-9 flex-1 rounded-xl" />
      <ShimmerBlock className="h-9 w-24 rounded-xl flex-shrink-0" />
      <ShimmerBlock className="h-9 w-20 rounded-xl flex-shrink-0" />
    </div>
    <div className="flex items-center gap-2 px-1">
      <ShimmerBlock className="h-3 w-20" />
      <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
      <ShimmerBlock className="h-3 w-12" />
    </div>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3 items-start">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="p-3.5 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-zinc-800/80 shadow-xs space-y-2.5"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <ShimmerBlock className="w-10 h-10 rounded-xl flex-shrink-0" />
              <div className="space-y-1.5 flex-1 min-w-0">
                <ShimmerBlock className="h-3.5 w-3/5" />
                <ShimmerBlock className="h-2.5 w-2/5" />
              </div>
            </div>
            <ShimmerBlock className="h-4 w-16 flex-shrink-0" />
          </div>
          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-zinc-800/60">
            <ShimmerBlock className="h-2.5 w-24" />
            <ShimmerBlock className="h-6 w-16 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const ArchiveViewSkeleton: React.FC<{ count?: number }> = ({ count = 4 }) => (
  <div role="status" aria-busy="true" aria-label="Loading archive" className="space-y-3.5">
    <div className="grid grid-cols-2 gap-2">
      <ShimmerBlock className="h-10 rounded-xl" />
      <ShimmerBlock className="h-10 rounded-xl" />
    </div>
    <ShimmerBlock className="h-10 w-full rounded-xl" />
    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3.5 items-start">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="p-4 rounded-2xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-xs space-y-3"
        >
          <div className="flex items-center gap-3">
            <ShimmerBlock className="w-11 h-11 rounded-2xl flex-shrink-0" />
            <div className="space-y-2 flex-1 min-w-0">
              <ShimmerBlock className="h-3.5 w-1/2" />
              <ShimmerBlock className="h-2.5 w-2/3" />
            </div>
            <ShimmerBlock className="h-7 w-16 rounded-xl flex-shrink-0" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const AccountSecuritySkeleton: React.FC = () => (
  <div role="status" aria-busy="true" aria-label="Loading account settings" className="space-y-4">
    <div className="grid grid-cols-3 gap-2">
      <ShimmerBlock className="h-10 rounded-xl" />
      <ShimmerBlock className="h-10 rounded-xl" />
      <ShimmerBlock className="h-10 rounded-xl" />
    </div>
    <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-zinc-800 shadow-xs space-y-4">
      <div className="flex items-center gap-3.5">
        <ShimmerBlock className="w-14 h-14 rounded-2xl flex-shrink-0" />
        <div className="space-y-2 flex-1 min-w-0">
          <ShimmerBlock className="h-4 w-2/5" />
          <ShimmerBlock className="h-3 w-3/5" />
        </div>
      </div>
      <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-zinc-800">
        <ShimmerBlock className="h-11 w-full rounded-xl" />
        <ShimmerBlock className="h-11 w-full rounded-xl" />
        <ShimmerBlock className="h-11 w-4/5 rounded-xl" />
      </div>
    </div>
  </div>
);

export const SavedAccountsListSkeleton: React.FC<{ count?: number }> = ({ count = 2 }) => (
  <div role="status" aria-busy="true" aria-label="Loading saved accounts" className="space-y-2">
    {Array.from({ length: count }).map((_, idx) => (
      <div
        key={idx}
        className="p-3 rounded-2xl bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <ShimmerBlock className="w-10 h-10 rounded-xl flex-shrink-0" />
          <div className="space-y-1.5 flex-1 min-w-0">
            <ShimmerBlock className="h-3 w-2/5" />
            <ShimmerBlock className="h-2.5 w-3/5" />
          </div>
        </div>
        <ShimmerBlock className="h-7 w-16 rounded-lg flex-shrink-0" />
      </div>
    ))}
  </div>
);

export const AuthScreenSkeleton: React.FC<{ isModal?: boolean }> = ({ isModal = false }) => {
  const card = (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading authentication"
      className="w-full max-w-md mx-auto p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800 shadow-xl space-y-5"
    >
      <div className="flex flex-col items-center gap-2.5">
        <ShimmerBlock className="w-12 h-12 rounded-2xl" />
        <ShimmerBlock className="h-5 w-36" />
        <ShimmerBlock className="h-3 w-52" />
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <ShimmerBlock className="h-9 rounded-xl" />
        <ShimmerBlock className="h-9 rounded-xl" />
      </div>
      <div className="space-y-3">
        <ShimmerBlock className="h-11 w-full rounded-xl" />
        <ShimmerBlock className="h-11 w-full rounded-xl" />
        <ShimmerBlock className="h-11 w-full rounded-xl" />
      </div>
    </div>
  );

  if (isModal) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
        {card}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-screen flex items-center justify-center p-4 bg-slate-50 dark:bg-[#0B0E14]">
      {card}
    </div>
  );
};

export const SecurityLockSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading security lock"
    className="flex-1 min-h-screen flex flex-col items-center justify-center p-6 bg-slate-50 dark:bg-[#0B0E14] gap-6"
  >
    <div className="flex flex-col items-center gap-3">
      <ShimmerBlock className="w-14 h-14 rounded-2xl" />
      <ShimmerBlock className="h-5 w-40" />
      <ShimmerBlock className="h-3 w-56" />
    </div>
    <div className="flex items-center gap-3">
      <ShimmerBlock className="w-3.5 h-3.5 rounded-full" />
      <ShimmerBlock className="w-3.5 h-3.5 rounded-full" />
      <ShimmerBlock className="w-3.5 h-3.5 rounded-full" />
      <ShimmerBlock className="w-3.5 h-3.5 rounded-full" />
    </div>
    <div className="grid grid-cols-3 gap-3.5 w-full max-w-[260px]">
      {Array.from({ length: 9 }).map((_, idx) => (
        <ShimmerBlock key={idx} className="h-14 rounded-2xl" />
      ))}
    </div>
  </div>
);

export const FriendRequestsListSkeleton: React.FC<{ count?: number; nested?: boolean }> = ({ count = 3, nested = false }) => (
  <div
    {...(nested ? { 'aria-hidden': true } : { role: 'status', 'aria-busy': true, 'aria-label': 'Loading friend requests' })}
    className="space-y-2.5"
  >
    {Array.from({ length: count }).map((_, idx) => (
      <div
        key={idx}
        className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800/80 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <ShimmerBlock className="w-9 h-9 rounded-xl flex-shrink-0" />
            <div className="space-y-1.5 flex-1 min-w-0">
              <ShimmerBlock className="h-3 w-24" />
              <ShimmerBlock className="h-2.5 w-16" />
            </div>
          </div>
          <ShimmerBlock className="h-5 w-16 rounded-lg flex-shrink-0" />
        </div>
        <ShimmerBlock className="h-3 w-4/5" />
        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60 dark:border-zinc-800/60">
          <ShimmerBlock className="h-8 rounded-xl" />
          <ShimmerBlock className="h-8 rounded-xl" />
        </div>
      </div>
    ))}
  </div>
);

export const SendFriendRequestFormSkeleton: React.FC = () => (
  <div role="status" aria-busy="true" aria-label="Loading friend request status" className="space-y-3">
    <ShimmerBlock className="h-4 w-24 rounded-md" />
    <ShimmerBlock className="h-10 w-full rounded-xl" />
    <ShimmerBlock className="h-11 w-full rounded-xl" />
    <ShimmerBlock className="h-10 w-full rounded-xl" />
  </div>
);

export const FriendRequestsModalSkeleton: React.FC = () => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading friend requests dialog"
      className="w-full max-w-md max-h-[85vh] rounded-3xl bg-white dark:bg-[#121620] border border-slate-200 dark:border-zinc-800 shadow-2xl overflow-hidden flex flex-col"
    >
      <div className="p-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShimmerBlock className="w-9 h-9 rounded-xl" />
          <div className="space-y-1.5">
            <ShimmerBlock className="h-3.5 w-28" />
            <ShimmerBlock className="h-2.5 w-40" />
          </div>
        </div>
        <ShimmerBlock className="w-7 h-7 rounded-lg" />
      </div>
      <div className="grid grid-cols-2 gap-1.5 p-2 bg-slate-100/80 dark:bg-zinc-900/80 border-b border-slate-200 dark:border-zinc-800">
        <ShimmerBlock className="h-8 rounded-xl" />
        <ShimmerBlock className="h-8 rounded-xl" />
      </div>
      <div className="p-4">
        <FriendRequestsListSkeleton count={2} nested={true} />
      </div>
    </div>
  </div>
);

export const NotificationsListSkeleton: React.FC<{ count?: number }> = ({ count = 4 }) => (
  <div role="status" aria-busy="true" aria-label="Loading notifications" className="space-y-2.5">
    {Array.from({ length: count }).map((_, idx) => (
      <div
        key={idx}
        className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 flex items-start gap-3"
      >
        <ShimmerBlock className="w-9 h-9 rounded-xl flex-shrink-0" />
        <div className="space-y-2 flex-1 min-w-0">
          <ShimmerBlock className="h-3 w-3/5" />
          <ShimmerBlock className="h-2.5 w-4/5" />
          <ShimmerBlock className="h-2 w-1/4" />
        </div>
      </div>
    ))}
  </div>
);

export const InlineListSkeleton: React.FC = () => (
  <div role="status" aria-busy="true" aria-label="Loading list" className="space-y-1.5 px-2 py-1">
    <ShimmerBlock className="h-3 w-3/4 mx-auto" />
    <ShimmerBlock className="h-2.5 w-1/2 mx-auto" />
  </div>
);

export const ModalDialogSkeleton: React.FC = () => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading dialog"
      className="w-full max-w-md rounded-3xl bg-white dark:bg-[#121620] border border-slate-200 dark:border-zinc-800 shadow-2xl p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShimmerBlock className="w-9 h-9 rounded-xl" />
          <div className="space-y-1.5">
            <ShimmerBlock className="h-3.5 w-32" />
            <ShimmerBlock className="h-2.5 w-44" />
          </div>
        </div>
        <ShimmerBlock className="w-7 h-7 rounded-lg" />
      </div>
      <div className="space-y-2.5">
        <ShimmerBlock className="h-10 w-full rounded-xl" />
        <ShimmerBlock className="h-10 w-full rounded-xl" />
        <ShimmerBlock className="h-11 w-full rounded-xl" />
      </div>
    </div>
  </div>
);
