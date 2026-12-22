export function SkeletonRows() {
  return (
    <div>
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="skel">
          <i className="sk-ring" />
          <div className="sk-lines">
            <i className="sk-a" />
            <i className="sk-b" />
            <i className="sk-c" />
          </div>
          <i className="sk-btn" />
        </div>
      ))}
    </div>
  );
}
