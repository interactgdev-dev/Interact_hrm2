"use client";

import React from "react";
import styles from "./system-control-demo.module.css";
import type { GlobalFeature } from "./system-control-data";

type Props = {
  features: GlobalFeature[];
  onToggle: (key: string) => void;
  onSave: () => void;
  readOnly?: boolean;
};

export default function FeaturesTab({ features, onToggle, onSave, readOnly }: Props) {
  const byKey = new Map(features.map((f) => [f.key, f]));
  const parentOf = (f: GlobalFeature) => (f.parentKey ? byKey.get(f.parentKey) : undefined);
  const optionsOf = (f: GlobalFeature) => features.filter((o) => o.parentKey === f.key);
  const ordered = features.filter((f) => !parentOf(f)).flatMap((f) => [f, ...optionsOf(f)]);

  return (
    <div className={styles.panelBody}>
      <div className={styles.sectionHead}>
        <div>
          <h2 className={styles.sectionTitle}>Global features</h2>
          <p className={styles.sectionSub}>
            If a feature is OFF, it is hidden for every role — even when the permission is checked
            in the matrix.
          </p>
        </div>
        <button
          type="button"
          className={styles.btnSolidPurple}
          onClick={onSave}
          disabled={readOnly}
        >
          Save changes
        </button>
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.dataTable}>
          <thead>
            <tr>
              <th>Feature</th>
              <th>Description</th>
              <th className={styles.colToggle}>Enabled</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((feat) => {
              const parent = parentOf(feat);
              const paused = Boolean(parent && !parent.on);
              const options = optionsOf(feat);
              const activeCount = options.filter((o) => o.on).length;
              return (
                <tr
                  key={feat.key}
                  className={parent ? `${styles.featureOptionRow} ${paused ? styles.featureOptionPaused : ""}` : undefined}
                >
                  <td className={styles.featureNameCell}>{feat.name}</td>
                  <td className={styles.mutedCell}>
                    {feat.desc}
                    {options.length > 0 && (
                      <span className={styles.featureOptionSummary}>
                        {!feat.on
                          ? "Turn this on to choose which cases send alerts."
                          : activeCount === 0
                            ? "No cases selected, so no alerts will be sent."
                            : `${activeCount} of ${options.length} cases selected.`}
                      </span>
                    )}
                  </td>
                  <td>
                    <label className={styles.toggle}>
                      <input
                        type="checkbox"
                        aria-label={parent ? `${parent.name}: ${feat.name}` : feat.name}
                        checked={feat.on}
                        disabled={readOnly || paused}
                        onChange={() => onToggle(feat.key)}
                      />
                      <span className={styles.toggleSlider} />
                    </label>
                    <span className={`${styles.statusPill} ${feat.on ? styles.statusOn : styles.statusOff}`}>
                      {feat.on ? "ON" : "OFF"}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
