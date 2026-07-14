export function PageChrome({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="bg-forest" aria-hidden="true" />
      <div className="bg-glow" aria-hidden="true" />
      {children}
    </>
  );
}
