import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import Shell from "gi://Shell";
import St from "gi://St";

export type PileMessage = St.Button & {
  expanded: boolean;
  expand: (animate: boolean) => void;
  unexpand: (animate: boolean) => void;
};

export type PileCard = St.Bin & { child: PileMessage };

const MAXIMUM_STACKED_CARDS = 3;
const HEIGHT_OFFSET = 10;
const HEIGHT_OFFSET_REDUCTION = 1.4;
const WIDTH_OFFSET = 6;
const EXPANDED_SPACING = 8;
const ANIMATION_TIME = 200;
const SECOND_IN_STACK = "second-in-stack";
const LOWER_IN_STACK = "lower-in-stack";

/** Hides a stacked card's text at once, as restack() does with a fade. */
export function hideStackedContent(message: PileMessage) {
  for (const content of message.get_children()) content.opacity = 0;
}

export const NotificationPile = GObject.registerClass(
  {
    Properties: {
      expansion: GObject.ParamSpec.double(
        "expansion",
        null,
        null,
        GObject.ParamFlags.READWRITE,
        0,
        1,
        0,
      ),
    },
  },
  class NotificationPile extends St.Widget {
    private _expansion = 0;
    private cards: PileCard[] = [];
    private leaving = new Set<PileCard>();
    expanded = false;
    private _upward = false;
    restacked: (() => void) | null = null;

    set upward(upward: boolean) {
      if (upward === this._upward) return;
      this._upward = upward;
      this.queue_relayout();
    }

    get expansion() {
      return this._expansion;
    }

    set expansion(value: number) {
      const expansion = Math.min(1, Math.max(0, value));
      if (expansion === this._expansion) return;
      this._expansion = expansion;
      this.notify("expansion");
      this.queue_relayout();
    }

    addCard(card: PileCard, index: number) {
      this.cards.splice(index, 0, card);
      this.add_child(card);
      if (this.expanded) card.child.expand(false);
      if (index === 0 && this.cards.length > 1) {
        card.opacity = 0;
        card.ease({
          opacity: 255,
          duration: ANIMATION_TIME,
          mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
      }
      this.restack();
    }

    removeCard(card: PileCard, animate: boolean) {
      const index = this.cards.indexOf(card);
      if (index < 0) return;
      this.cards.splice(index, 1);
      if (!animate || index > 0 || !this.mapped) {
        card.destroy();
        this.restack();
        return;
      }
      this.leaving.add(card);
      this.restack();
      card.remove_all_transitions();
      card.ease({
        opacity: 0,
        duration: ANIMATION_TIME,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onStopped: () => {
          this.leaving.delete(card);
          card.destroy();
        },
      });
    }

    expand(animate: boolean) {
      if (!animate) {
        this.cards[0]?.child.expand(false);
        return;
      }
      this.expanded = true;
      for (const card of this.cards) card.child.expand(true);
      this.restack();
      this.animateExpansion(1);
    }

    collapse() {
      if (!this.expanded) return;
      this.expanded = false;
      for (const card of this.cards) card.child.unexpand(true);
      this.restack();
      this.animateExpansion(0);
    }

    private animateExpansion(target: number) {
      this.remove_transition("expansion");
      if (!this.mapped) {
        this.expansion = target;
        return;
      }
      this.ease_property("expansion", target, {
        duration: ANIMATION_TIME,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });
    }

    restack() {
      for (const [index, card] of this.cards.entries()) {
        const message = card.child;
        const stacked = !this.expanded && index > 0;
        message.remove_style_pseudo_class(SECOND_IN_STACK);
        message.remove_style_pseudo_class(LOWER_IN_STACK);
        if (stacked)
          message.add_style_pseudo_class(
            index === 1 ? SECOND_IN_STACK : LOWER_IN_STACK,
          );
        for (const content of message.get_children())
          content.ease({
            opacity: stacked ? 0 : 255,
            duration: this.mapped ? ANIMATION_TIME : 0,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
          });
        Shell.util_set_hidden_from_pick(card, stacked);
      }
      for (const card of this.cards.toReversed())
        this.set_child_above_sibling(card, null);
      for (const card of this.leaving) {
        Shell.util_set_hidden_from_pick(card, true);
        this.set_child_above_sibling(card, null);
      }
      this.queue_relayout();
      this.restacked?.();
    }

    private measured() {
      return this.cards.length ? this.cards : [...this.leaving];
    }

    vfunc_get_preferred_width(forHeight: number): [number, number] {
      let [minimum, natural] = [0, 0];
      for (const card of this.measured()) {
        const [cardMinimum, cardNatural] = card.get_preferred_width(forHeight);
        minimum = Math.max(minimum, cardMinimum);
        natural = Math.max(natural, cardNatural);
      }
      return [minimum, natural];
    }

    vfunc_get_preferred_height(forWidth: number): [number, number] {
      const cards = this.measured();
      if (!cards.length) return [0, 0];
      let [collapsedMinimum, collapsedNatural] =
        cards[0].get_preferred_height(forWidth);
      let [expandedMinimum, expandedNatural] = [
        collapsedMinimum,
        collapsedNatural,
      ];
      let offset = HEIGHT_OFFSET;
      for (const [index, card] of cards.entries()) {
        if (index === 0) continue;
        const [minimum, natural] = card.get_preferred_height(forWidth);
        expandedMinimum += minimum + EXPANDED_SPACING;
        expandedNatural += natural + EXPANDED_SPACING;
        if (index < MAXIMUM_STACKED_CARDS) {
          collapsedMinimum += offset;
          collapsedNatural += offset;
          offset /= HEIGHT_OFFSET_REDUCTION;
        }
      }
      const expansion = this._expansion;
      return [
        collapsedMinimum + expansion * (expandedMinimum - collapsedMinimum),
        collapsedNatural + expansion * (expandedNatural - collapsedNatural),
      ];
    }

    vfunc_allocate(box: Clutter.ActorBox) {
      this.set_allocation(box);
      const width = box.x2 - box.x1;
      const bottom = box.y2 - box.y1;
      const expansion = this._expansion;
      const area = new Clutter.ActorBox({ x1: 0, y1: 0, x2: width, y2: 0 });
      const place = (card: PileCard) =>
        card.allocate(
          this._upward
            ? new Clutter.ActorBox({
                x1: area.x1,
                x2: area.x2,
                y1: bottom - area.y2,
                y2: bottom - area.y1,
              })
            : area,
        );
      for (const card of this.leaving) {
        const [, natural] = card.get_preferred_height(width);
        area.y2 = Math.min(natural, bottom);
        place(card);
      }
      let offset = HEIGHT_OFFSET;
      for (const [index, card] of this.cards.entries()) {
        const [, natural] = card.get_preferred_height(width);
        if (index === 0) {
          area.y2 = natural;
        } else {
          const widthOffset = (1 - expansion) * WIDTH_OFFSET;
          area.x1 += widthOffset;
          area.x2 -= widthOffset;
          area.y2 += offset + expansion * (natural + EXPANDED_SPACING - offset);
          if (area.y2 > bottom) area.y2 = bottom;
          else offset /= HEIGHT_OFFSET_REDUCTION;
        }
        area.y1 = area.y2 - natural;
        place(card);
      }
    }
  },
);

export type NotificationPile = InstanceType<typeof NotificationPile>;
