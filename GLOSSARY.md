# Warehouse management

The warehouse assistant answers questions about inventory, storage locations, and reorder status.

## Language

**ยอดคงเหลือ (Stock on hand)**

The recorded quantity of a product across all storage locations. For a query scoped to a zone or location, the reported quantity covers only that area.

**จุดสั่งซื้อ (Reorder threshold)**

The minimum total **ยอดคงเหลือ** for a product across all storage locations. A product falls below its reorder threshold when the total quantity is less than that minimum.

**ตำแหน่งจัดเก็บ (Storage location)**

A bin where inventory can be held. Its location code identifies the zone, aisle, and shelf.

**สินค้าหมดสต็อก (Stockout)**

A product with zero **ยอดคงเหลือ** across the warehouse. A product with no inventory entries has zero stock on hand.
