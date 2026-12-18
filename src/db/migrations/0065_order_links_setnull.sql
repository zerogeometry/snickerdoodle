ALTER TABLE "order_item_artwork" DROP CONSTRAINT "order_item_artwork_source_object_id_storage_objects_id_fk";
--> statement-breakpoint
ALTER TABLE "order_item_artwork" DROP CONSTRAINT "order_item_artwork_print_object_id_storage_objects_id_fk";
--> statement-breakpoint
ALTER TABLE "order_item_artwork" ADD CONSTRAINT "order_item_artwork_source_object_id_storage_objects_id_fk" FOREIGN KEY ("source_object_id") REFERENCES "public"."storage_objects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_artwork" ADD CONSTRAINT "order_item_artwork_print_object_id_storage_objects_id_fk" FOREIGN KEY ("print_object_id") REFERENCES "public"."storage_objects"("id") ON DELETE set null ON UPDATE no action;