import { T, useGT } from "gt-react";
import { Puzzle } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";

export const KEEPER_FILL_STORE =
  "https://chromewebstore.google.com/detail/bfogiafebfohielmmehodmfbbebbbpei";
export const KEEPER_WEB_VAULT = "https://keepersecurity.com/vault/";

export function PreviewExtensionsMenu({
  onOpenVault,
  onOpenStore,
}: {
  onOpenVault: () => void;
  onOpenStore: () => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label={gt`Extensions`}
            title={gt`Extensions`}
          >
            <Puzzle aria-hidden />
          </Button>
        }
      />
      <MenuPopup align="end" sideOffset={6}>
        <MenuGroup>
          <MenuGroupLabel>
            <T>KeeperFill installation requires a supported Chromium browser.</T>
          </MenuGroupLabel>
          <MenuItem onClick={onOpenStore}>
            <T>KeeperFill in Chrome Web Store</T>
          </MenuItem>
          <MenuItem onClick={onOpenVault}>
            <T>Open Keeper Web Vault</T>
          </MenuItem>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
