import { observer } from "mobx-react";
import type { AppContext } from "../appContext";
import Myhr from "../misc/myhr";
import { Container } from "../misc/container";
import DomHeader from "./domHeader";
import DomEnergyOverview from "./domEnergyOverview";
import DomRoomsUpDown from "./domRoomsUpDown";

type DomProps = {
  appContext: AppContext;
  className?: string;
};

const Dom = observer(({ appContext, className }: DomProps) => (
  <Container className={className}>
    <DomHeader appContext={appContext} />
    <Myhr />
    <DomEnergyOverview appContext={appContext} />
    <Myhr />
    <DomRoomsUpDown appContext={appContext} />
  </Container>
));

export default Dom;
