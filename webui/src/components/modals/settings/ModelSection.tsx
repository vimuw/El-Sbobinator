import React, { useMemo, useCallback } from 'react';
import type { ModelOption } from '../../../bridge';
import { sortModelsByVersion, DEFAULT_MODEL } from '../../../utils';
import { CustomSelect } from './CustomSelect';
import { Cpu } from 'lucide-react';
import { SettingsSectionHeading } from './SettingsLayout';
import { UnsavedSectionMark } from './UnsavedSectionMark';

interface ModelSectionProps {
  preferredModel: string;
  setPreferredModel: (model: string) => void;
  availableModels: ModelOption[];
  /** The chosen model differs from the saved one until "Salva e Chiudi". */
  unsaved?: boolean;
}

export const ModelSection: React.FC<ModelSectionProps> = React.memo(({
  preferredModel,
  setPreferredModel,
  availableModels,
  unsaved = false,
}) => {
  const sortedModels = useMemo(
    () => sortModelsByVersion(availableModels),
    [availableModels]
  );

  const handlePrimaryModelChange = useCallback((nextPrimary: string) => {
    setPreferredModel(nextPrimary);
  }, [setPreferredModel]);

  const primaryModelOptions = useMemo(
    () => sortedModels.map(m => ({
      value: m.id,
      label: m.label,
      badge: (m.is_default || m.id === DEFAULT_MODEL) ? 'Predefinito' : undefined,
      // The profile's short note, if any, shown as text so touch screens see it too.
      sublabel: m.summary || undefined,
      // While choosing, the longer line under the name (e.g. "nelle ore di punta può fermarsi").
      description: m.description || undefined,
    })),
    [sortedModels],
  );

  return (
    <div className="space-y-2">
      <SettingsSectionHeading icon={Cpu} adornment={unsaved ? <UnsavedSectionMark /> : undefined}>
        Modello di trascrizione
      </SettingsSectionHeading>

      <CustomSelect
        value={preferredModel}
        onChange={handlePrimaryModelChange}
        options={primaryModelOptions}
      />
    </div>
  );
});

ModelSection.displayName = 'ModelSection';
