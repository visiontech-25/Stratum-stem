/** Renders the fixed local decorative logo and readable wordmark without inline styles. */
export function Brand() {
  return (
    <span className="brand">
      {/* This fixed local asset uses native picture markup because Image injects a CSP-blocked style. */}
      <picture>
        <img
          className="brand-symbol"
          src="/brand/stratum-symbol.png"
          width={56}
          height={56}
          alt=""
        />
      </picture>
      <span className="brand-wordmark">
        <span>
          Stratum<span className="brand-secondary">Stem</span>
        </span>
        <span className="brand-descriptor">Engineering Studio & Academy</span>
      </span>
    </span>
  );
}
